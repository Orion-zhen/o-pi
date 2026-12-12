import { compact, type CompactionResult } from "../context/compaction/compact.ts";
import { prepareCompaction, type CompactionPreparation } from "../context/compaction/prepare.ts";
import { branchToSummarize, generateBranchSummary } from "../context/compaction/branch.ts";
import type { AgentContext, AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import { type Api, contentText, retryDelayMs } from "@earendil-works/pi-ai";
import {
	type AssistantMessage, type Model,
	isContextOverflow, isRecoverableLength, isRetryableAssistantError,
} from "@earendil-works/pi-ai/compat";
import { formatNoModelSelectedMessage } from "../models/auth/guidance.ts";
import { contextUsage, estimateContextTokens, calculateContextTokens, estimateProjectedContextTokens, estimateTokens } from "../context/budget.ts";
import { setTimeout as delay } from "node:timers/promises";
import type { SessionEntry, SessionProjection } from "./history/types.ts";
import type { SummaryRequest } from "../context/compaction/summary.ts";
import type { WorkspaceSession } from "./workspace-session.ts";

interface SummaryTask {
	kind: "manual" | "threshold" | "overflow" | "branchSummary";
	controller: AbortController;
	retry: { attempt: number; maxAttempts: number; retryAt: number | null } | null;
}

interface TreeNavigationTarget {
	newLeafId: string | null;
	editorText?: string;
}

function resolveTreeNavigationTarget(entry: SessionEntry): TreeNavigationTarget {
	if (entry.type === "message" && entry.message.role === "user") {
		return { newLeafId: entry.parentId, editorText: contentText(entry.message.content, "") };
	}
	if (entry.type === "custom_message") {
		return { newLeafId: entry.parentId, editorText: contentText(entry.content, "") };
	}
	return { newLeafId: entry.id };
}

export class SessionRecovery {
	constructor(private session: WorkspaceSession) {}

	private summary: SummaryTask | undefined;
	overflowRecoveryAttempted = false;
	private retryAbortController: AbortController | undefined;
	private retryAttempt = 0;
	private readonly entryIdsByMessage = new WeakMap<AgentMessage, string>();
	private lastAssistantMessage: AssistantMessage | undefined;

	acceptMessage(message: AgentMessage, entryId: string) {
		this.entryIdsByMessage.set(message, entryId);
		if (message.role !== "assistant") return;
		this.lastAssistantMessage = message;
		if (message.stopReason !== "error" && message.stopReason !== "length") this.overflowRecoveryAttempted = false;
		if (message.stopReason !== "error" && this.retryAttempt > 0) {
			this.session.emit({ type: "auto_retry_end", success: true, attempt: this.retryAttempt });
			this.retryAttempt = 0;
		}
	}

	async compactBeforeNextAssistantResponse(context: AgentContext): Promise<AgentContext> {
		const { model, sessionManager, settingsManager } = this.session;
		const projection = sessionManager.buildSessionProjection();
		const current = { ...context, messages: projection.messages };
		if (!model || model.contextWindow <= 0) return current;
		const settings = settingsManager.getCompactionSettings(model);
		if (!settings.enabled || estimateProjectedContextTokens(projection) <= model.contextWindow - settings.reserveTokens) return current;
		await this.runAutoCompaction("threshold", false, projection);
		return { ...context, messages: sessionManager.buildSessionProjection().messages };
	}

	// 投影和实时追加都保留来源条目，重试时不依赖可能变化的消息下标。
	trackProjection(projection: SessionProjection) {
		for (const { sourceEntry, messages } of projection.entries) {
			for (const message of messages) this.entryIdsByMessage.set(message, sourceEntry.id);
		}
	}

	refreshFinalizedContext() {
		const projection = this.session.sessionManager.buildSessionProjection();
		this.trackProjection(projection);
		this.session.agent.state.messages = projection.messages;
		return projection;
	}

	willRetryAfterAgentEnd(event: Extract<AgentEvent, { type: "agent_end" }>): boolean {
		if (this.session.abortRequested) return false;
		const settings = this.session.settingsManager.getRetrySettings();
		if (!settings.enabled || this.retryAttempt >= settings.maxRetries) {
			return false;
		}

		const message = event.messages.findLast(m => m.role === "assistant");
		return !!message && this.isRetryableError(message);
	}

	private entryId(message: AgentMessage): string {
		const id = this.entryIdsByMessage.get(message);
		if (id === undefined) throw new Error("Cannot recover a message without a source entry");
		return id;
	}

	private omitRecoveryAttempt(message: AssistantMessage) {
		const entryId = this.entryId(message);
		const targets = [entryId];
		const toolCallIds = new Set(message.content.flatMap(block => block.type === "toolCall" ? [block.id] : []));
		if (toolCallIds.size) {
			const messages = this.session.agent.state.messages;
			const index = messages.findIndex(m => this.entryIdsByMessage.get(m) === entryId);
			for (const next of index < 0 ? [] : messages.slice(index + 1)) {
				if (next.role === "assistant") break;
				if (next.role === "toolResult" && toolCallIds.has(next.toolCallId)) targets.push(this.entryId(next));
			}
		}
		for (const target of targets) {
			const entry = this.session.sessionManager.appendContextEdit(target, null);
			this.session.emit({ type: "entry_appended", entry });
		}
		return this.refreshFinalizedContext();
	}

	get summaryStatus() {
		if (!this.summary) return false;
		const kind = this.summary.kind === "branchSummary" ? "branchSummary" : "compaction";
		return { kind, retry: this.summary.retry } as const;
	}

	get isCompacting() {
		return this.summary !== undefined;
	}

	get blocksPrompt() {
		return this.summary?.kind === "manual" || this.summary?.kind === "branchSummary";
	}

	private startSummary(kind: SummaryTask["kind"]): SummaryTask {
		if (this.summary) throw new Error("压缩已在进行。");
		this.summary = { kind, controller: new AbortController(), retry: null };
		return this.summary;
	}

	private finishSummary() {
		this.summary = undefined;
		this.session.resolveIdle();
	}

	abortSummary() {
		this.summary?.controller.abort();
	}

	async handlePostAgentRun(): Promise<boolean> {
		const message = this.lastAssistantMessage;
		this.lastAssistantMessage = undefined;
		if (this.session.abortRequested) {
			this.finishCancelledRetry();
			return false;
		}
		if (!message) return this.session.agent.hasQueuedMessages();

		if (this.isRetryableError(message) && (await this.prepareRetry(message))) {
			if (this.session.abortRequested) this.finishCancelledRetry();
			return !this.session.abortRequested;
		}
		if (this.session.abortRequested) {
			this.finishCancelledRetry();
			return false;
		}

		if (message.stopReason === "error" && this.retryAttempt > 0) {
			this.session.emit({
				type: "auto_retry_end",
				success: false,
				attempt: this.retryAttempt,
				...(message.errorMessage !== undefined && { finalError: message.errorMessage }),
			});
			this.retryAttempt = 0;
		}

		if (await this.checkCompaction(message)) {
			return !this.session.abortRequested;
		}

		return !this.session.abortRequested && this.session.agent.hasQueuedMessages();
	}

	private async runCompaction(
		task: SummaryTask, model: Model<Api>, preparation: CompactionPreparation, customInstructions?: string,
	): Promise<CompactionResult> {
		const { signal } = task.controller;
		signal.throwIfAborted();
		const result = await compact(preparation, this.summaryRequest(task, model, customInstructions));
		signal.throwIfAborted();
		const entry = this.session.sessionManager.appendCompaction(result);
		this.session.emit({ type: "entry_appended", entry });
		const { messages } = this.refreshFinalizedContext();
		const estimatedTokensAfter = messages.reduce((sum, message) => sum + estimateTokens(message), 0);
		return { ...result, estimatedTokensAfter };
	}

	async compact(customInstructions?: string): Promise<CompactionResult> {
		await this.session.abort();
		const task = this.startSummary("manual");
		let result: CompactionResult | undefined;
		let errorMessage: string | undefined;
		try {
			this.session.emit({ type: "compaction_start", reason: "manual" });
			const { model, sessionManager, settingsManager } = this.session;
			if (!model) throw new Error(formatNoModelSelectedMessage());
			const projection = sessionManager.buildSessionProjection();
			const preparation = prepareCompaction(projection, settingsManager.getCompactionSettings(model));
			if (!preparation) {
				throw new Error(projection.branch.at(-1)?.type === "compaction" ? "Already compacted" : "Nothing to compact (session too small)");
			}
			result = await this.runCompaction(task, model, preparation, customInstructions);
			return result;
		} catch (error) {
			if (!task.controller.signal.aborted) errorMessage = `Compaction failed: ${error instanceof Error ? error.message : String(error)}`;
			throw error;
		} finally {
			// 手动压缩结束事件的订阅者应能立即发起下一次操作。
			this.finishSummary();
			this.session.emit({ type: "compaction_end", reason: "manual", result, aborted: task.controller.signal.aborted,
				willRetry: false, ...(errorMessage && { errorMessage }) });
		}
	}

	async checkCompaction(assistantMessage: AssistantMessage, skipAbortedCheck = true): Promise<boolean> {
		const { model, settingsManager, sessionManager } = this.session;
		if (!model || (skipAbortedCheck && assistantMessage.stopReason === "aborted")) return false;
		const settings = settingsManager.getCompactionSettings(model);
		if (!settings.enabled) return false;

		const sameModel = model.provider === assistantMessage.provider && model.id === assistantMessage.model;
		const { contextWindow } = model;
		const projection = sessionManager.buildSessionProjection();
		const { branch } = projection;
		const compactionEntry = branch.findLast(entry => entry.type === "compaction");
		if (compactionEntry && assistantMessage.timestamp <= Date.parse(compactionEntry.timestamp)) return false;

		const assistantEntryId = this.entryId(assistantMessage);
		const assistantIsProjected = projection.entries.some(({ sourceEntry, messages }) =>
			sourceEntry.id === assistantEntryId && messages.some(m => m.role === "assistant"));
		const assistantIndex = branch.findIndex(entry => entry.id === assistantEntryId);
		const entriesAfterAssistant = branch.slice(assistantIndex + 1);
		const hasPostAssistantContextEdit = entriesAfterAssistant.some((entry) => entry.type === "context_edit");
		// 编辑会让旧用量失效，但保留下来的显式溢出错误仍可恢复。
		const canRecover = sameModel && assistantIsProjected;
		const explicitOverflow = assistantMessage.stopReason === "error" && !entriesAfterAssistant.some(entry => entry.type === "compaction")
			&& isContextOverflow(assistantMessage);
		const contextOverflow = canRecover && (explicitOverflow || (!hasPostAssistantContextEdit && isContextOverflow(assistantMessage, contextWindow)));
		const recoverableLength = canRecover && isRecoverableLength(assistantMessage, model.maxTokens);
		if (contextOverflow || recoverableLength) {
			if (assistantMessage.stopReason === "stop") return this.runAutoCompaction("overflow", false, projection);

			if (this.overflowRecoveryAttempted) {
				const errorMessage = contextOverflow
					? "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model."
					: "Truncated response recovery failed after one compact-and-retry attempt.";
				this.session.emit({
					type: "compaction_end",
					reason: "overflow",
					result: undefined,
					aborted: false,
					willRetry: false,
					errorMessage,
				});
				return false;
			}

			this.overflowRecoveryAttempted = true;
			const retained = this.omitRecoveryAttempt(assistantMessage);
			return this.runAutoCompaction("overflow", true, retained);
		}

		let contextTokens: number;
		const hasContextEdits = projection.entries.some((entry) => entry.sourceEntry.type === "context_edit");
		const directContextTokens = assistantMessage.usage ? calculateContextTokens(assistantMessage.usage) : 0;
		if (hasContextEdits) {
			contextTokens = estimateProjectedContextTokens(projection);
		} else if (assistantMessage.stopReason === "error" || directContextTokens === 0) {
			const estimate = estimateContextTokens(this.session.agent.state.messages);
			if (compactionEntry && estimate.lastUsage && estimate.lastUsage.timestamp <= Date.parse(compactionEntry.timestamp)) return false;
			contextTokens = estimate.tokens;
		} else {
			contextTokens = directContextTokens;
		}
		if (contextTokens > contextWindow - settings.reserveTokens) {
			return this.runAutoCompaction("threshold", false, projection);
		}
		return false;
	}

	private async runAutoCompaction(
		reason: "overflow" | "threshold", willRetry: boolean, projection: SessionProjection,
	): Promise<boolean> {
		const { model, settingsManager } = this.session;
		if (!model) return false;
		const preparation = prepareCompaction(projection, settingsManager.getCompactionSettings(model));
		if (!preparation) return false;

		const task = this.startSummary(reason);
		try {
			this.session.emit({ type: "compaction_start", reason });
			const result = await this.runCompaction(task, model, preparation);
			this.session.emit({ type: "compaction_end", reason, result, aborted: false, willRetry });
			return willRetry || this.session.agent.hasQueuedMessages();
		} catch (error) {
			const aborted = task.controller.signal.aborted;
			const message = error instanceof Error ? error.message : "compaction failed";
			const prefix = reason === "overflow" ? "Context overflow recovery failed" : "Auto-compaction failed";
			this.session.emit({ type: "compaction_end", reason, result: undefined, aborted, willRetry: false,
				...(!aborted && { errorMessage: `${prefix}: ${message}` }) });
			return false;
		} finally {
			this.finishSummary();
		}
	}

	private isRetryableError(message: AssistantMessage): boolean {
		if (isContextOverflow(message, this.session.model?.contextWindow ?? 0)) return false;
		return isRetryableAssistantError(message);
	}

	private summaryRequest(task: SummaryTask, model: Model<Api>, customInstructions?: string): SummaryRequest {
		const { kind, controller } = task;
		return {
			model, thinkingLevel: this.session.thinkingLevel, signal: controller.signal,
			...(customInstructions !== undefined && { customInstructions }),
			streamFn: this.session.agent.streamFunction,
			retry: this.session.settingsManager.getRetrySettings(),
			callbacks: {
				onRetryScheduled: (attempt, maxAttempts, delayMs, errorMessage) => {
					task.retry = { attempt, maxAttempts, retryAt: Date.now() + delayMs };
					this.session.emit({ type: "summarization_retry_scheduled", attempt, maxAttempts, delayMs, errorMessage });
				},
				onRetryAttemptStart: () => {
					if (task.retry) task.retry = { ...task.retry, retryAt: null };
					this.session.emit(kind === "branchSummary"
						? { type: "summarization_retry_attempt_start", source: "branchSummary" }
						: { type: "summarization_retry_attempt_start", source: "compaction", reason: kind });
				},
				onRetryFinished: () => {
					task.retry = null;
					this.session.emit({ type: "summarization_retry_finished" });
				},
			},
		};
	}

	finishCancelledRetry(): void {
		if (this.retryAttempt === 0) return;
		const attempt = this.retryAttempt;
		this.retryAttempt = 0;
		this.session.emit({
			type: "auto_retry_end",
			success: false,
			attempt,
			finalError: "Retry cancelled",
		});
	}

	private async prepareRetry(message: AssistantMessage): Promise<boolean> {
		const settings = this.session.settingsManager.getRetrySettings();
		if (!settings.enabled || this.retryAttempt >= settings.maxRetries) return false;
		this.retryAttempt++;

		const delayMs = retryDelayMs(settings, this.retryAttempt);

		this.omitRecoveryAttempt(message);
		this.retryAbortController = new AbortController();
		try {
			this.session.emit({
				type: "auto_retry_start",
				attempt: this.retryAttempt,
				maxAttempts: settings.maxRetries,
				delayMs,
				errorMessage: message.errorMessage || "Unknown error",
			});
			await delay(delayMs, undefined, { signal: this.retryAbortController.signal });
		} catch {
			this.finishCancelledRetry();
			return false;
		} finally {
			this.retryAbortController = undefined;
		}

		return true;
	}

	abortRetry(): void {
		this.retryAbortController?.abort();
	}

	get isRetrying(): boolean {
		return this.retryAbortController !== undefined;
	}

	async navigateTree(
		targetId: string,
		options: { summarize: boolean; customInstructions?: string; replaceInstructions?: boolean },
	): Promise<string | undefined> {
		if (this.session.isStreaming || this.session.preparingInputs > 0) {
			throw new Error("Wait for the current response to finish before navigating the session tree.");
		}
		if (this.isCompacting) {
			throw new Error("Wait for the current compaction or tree navigation to finish before navigating the session tree.");
		}
		const { sessionManager, model, settingsManager } = this.session;
		const oldLeafId = sessionManager.getLeafId();
		const target = sessionManager.getEntry(targetId);
		if (!target) throw new Error(`Entry ${targetId} not found`);
		const { newLeafId, editorText } = resolveTreeNavigationTarget(target);
		if (targetId === oldLeafId && newLeafId === targetId) return;

		const entries = options.summarize ? branchToSummarize(sessionManager, oldLeafId, newLeafId) : [];
		if (options.summarize && !model) throw new Error("No model available for summarization");
		if (model && entries.length) {
			const task = this.startSummary("branchSummary");
			try {
				this.session.emit({ type: "branch_summary_start" });
				const result = await generateBranchSummary(entries, {
					...this.summaryRequest(task, model, options.customInstructions),
					...(options.replaceInstructions !== undefined && { replaceInstructions: options.replaceInstructions }),
					reserveTokens: settingsManager.getBranchSummaryReserveTokens(),
				});
				task.controller.signal.throwIfAborted();
				const entry = sessionManager.branchWithSummary(newLeafId, result);
				this.session.emit({ type: "entry_appended", entry });
			} catch (error) {
				if (task.controller.signal.aborted) return;
				throw error;
			} finally {
				this.finishSummary();
			}
		} else {
			sessionManager.branch(newLeafId);
		}
		this.refreshFinalizedContext();
		this.session.mcp.tools?.restore(sessionManager);
		this.session.restoreThinking();
		this.session.selection.navigated();
		return editorText;
	}

	getContextUsage() {
		const contextWindow = this.session.model?.contextWindow ?? 0;
		if (contextWindow <= 0) return undefined;
		return contextUsage(this.session.sessionManager.buildSessionProjection(), contextWindow);
	}
}
