import { compact } from "../context/compaction/compact.ts";
import { prepareCompaction, type CompactionPreparation } from "../context/compaction/prepare.ts";
import { branchToSummarize, generateBranchSummary } from "../context/compaction/branch.ts";
import type { AgentContext } from "@earendil-works/pi-agent-core";
import { type Api, clampThinkingLevel, contentText, retryDelayMs, type RetryPolicy } from "@earendil-works/pi-ai";
import {
	type AssistantMessage, type Model,
	isContextOverflow, isRecoverableLength, isRetryableAssistantError,
} from "@earendil-works/pi-ai/compat";
import { formatNoModelSelectedMessage } from "../models/auth/guidance.ts";
import { contextUsage, estimateContextTokens, calculateContextTokens, estimateProjectedContextTokens } from "../context/budget.ts";
import { setTimeout as delay } from "node:timers/promises";
import type { SessionEntry, SessionProjection } from "./history/types.ts";
import type { SummaryRequest } from "../context/compaction/summary.ts";
import type { WorkspaceSession } from "./workspace-session.ts";

interface SummaryTask {
	kind: "manual" | "threshold" | "overflow" | "branchSummary";
	controller: AbortController;
	retry: { attempt: number; maxAttempts: number; retryAt: number | null } | null;
}

interface Reply {
	id: string;
	message: AssistantMessage;
}

// 回放时正文可能被编辑，始终用原条目的 ID 隐藏失败尝试。
function lastProjectedReply({ entries }: SessionProjection): Reply | undefined {
	const entry = entries.findLast(item => item.messages.some(message => message.role === "assistant"));
	const message = entry?.messages.find(message => message.role === "assistant");
	if (entry && message) return { id: entry.sourceEntry.id, message };
}

function recoveryReason({ id, message }: Reply, model: Model<Api>, branch: SessionEntry[]) {
	if (model.provider !== message.provider || model.id !== message.model) return;
	const later = branch.slice(branch.findLastIndex(entry => entry.id === id) + 1);
	// 编辑会让旧用量失效，但保留下来的显式溢出错误仍可恢复。
	if (message.stopReason === "error" && !later.some(entry => entry.type === "compaction") && isContextOverflow(message)) return "overflow";
	if (!later.some(entry => entry.type === "context_edit") && isContextOverflow(message, model.contextWindow)) return "overflow";
	if (isRecoverableLength(message, model.maxTokens)) return "length";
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
	private lastReply: Reply | undefined;

	acceptAssistant(message: AssistantMessage, id: string) {
		this.lastReply = { id, message };
		if (message.stopReason === "error") return;
		if (message.stopReason !== "length") this.overflowRecoveryAttempted = false;
		this.finishRetry();
	}

	async compactBeforeNextAssistantResponse(context: AgentContext): Promise<AgentContext> {
		const { model, sessionManager, settingsManager } = this.session;
		const projection = sessionManager.buildSessionProjection();
		const current = { ...context, messages: projection.messages };
		if (!model || model.contextWindow <= 0) return current;
		const settings = settingsManager.getCompactionSettings(model);
		if (!settings.enabled || estimateProjectedContextTokens(projection) <= model.contextWindow - settings.reserveTokens) return current;
		await this.runAutoCompaction("threshold", model, prepareCompaction(projection, settings));
		return { ...context, messages: sessionManager.buildSessionProjection().messages };
	}

	private retryOptions(message: AssistantMessage) {
		if (!isRetryableAssistantError(message) || isContextOverflow(message)) return;
		const settings = this.session.settingsManager.getRetrySettings();
		if (settings.enabled && this.retryAttempt < settings.maxRetries) return settings;
	}

	private omitRecoveryAttempt({ id, message }: Reply, projection?: SessionProjection) {
		const targets = [id];
		const toolCallIds = new Set(message.content.flatMap(block => block.type === "toolCall" ? [block.id] : []));
		if (toolCallIds.size) {
			const { entries } = projection ?? this.session.sessionManager.buildSessionProjection();
			const index = entries.findIndex(item => item.sourceEntry.id === id);
			for (const { sourceEntry, messages } of index < 0 ? [] : entries.slice(index + 1)) {
				if (messages.some(next => next.role === "assistant")) break;
				if (messages.some(next => next.role === "toolResult" && toolCallIds.has(next.toolCallId))) targets.push(sourceEntry.id);
			}
		}
		for (const target of targets) {
			const entry = this.session.sessionManager.omitFromContext(target);
			this.session.emit({ type: "entry_appended", entry });
		}
		return this.session.refreshContext();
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
		const reply = this.lastReply;
		this.lastReply = undefined;
		if (this.session.abortRequested) return false;
		if (!reply || reply.message.stopReason === "aborted") return this.session.agent.hasQueuedMessages();

		if (reply.message.stopReason === "error") {
			const settings = this.retryOptions(reply.message);
			if (settings) {
				await this.prepareRetry(reply, settings);
				return true;
			}
			this.finishRetry();
		}
		return await this.checkCompaction(reply) || this.session.agent.hasQueuedMessages();
	}

	private async runCompaction(
		task: SummaryTask, model: Model<Api>, preparation: CompactionPreparation, customInstructions?: string,
	): Promise<void> {
		const { signal } = task.controller;
		signal.throwIfAborted();
		const result = await compact(preparation, this.summaryRequest(task, model, customInstructions));
		signal.throwIfAborted();
		const entry = this.session.sessionManager.appendCompaction(result);
		this.session.emit({ type: "entry_appended", entry });
		this.session.refreshContext();
	}

	async compact(customInstructions?: string): Promise<void> {
		if (this.isCompacting) throw new Error("压缩已在进行。");
		await this.session.abort();
		const task = this.startSummary("manual");
		try {
			this.session.emit({ type: "compaction_start", reason: "manual" });
			const { model, sessionManager, settingsManager } = this.session;
			if (!model) throw new Error(formatNoModelSelectedMessage());
			const projection = sessionManager.buildSessionProjection();
			const preparation = prepareCompaction(projection, settingsManager.getCompactionSettings(model));
			if (!preparation) {
				throw new Error(projection.branch.at(-1)?.type === "compaction" ? "Already compacted" : "Nothing to compact (session too small)");
			}
			await this.runCompaction(task, model, preparation, customInstructions);
		} finally {
			// 手动压缩结束事件的订阅者应能立即发起下一次操作。
			this.finishSummary();
			this.session.emit({ type: "compaction_end", reason: "manual", aborted: task.controller.signal.aborted });
		}
	}

	/** 输入前检查分支中的最后一条回复，运行后只对本次回复决定是否重试。 */
	async checkCompaction(current?: Reply): Promise<boolean> {
		const { model, settingsManager, sessionManager } = this.session;
		if (!model) return false;
		const settings = settingsManager.getCompactionSettings(model);
		if (!settings.enabled) return false;

		const projection = sessionManager.buildSessionProjection();
		const projected = lastProjectedReply(projection);
		const reply = current ?? projected;
		if (!reply) return false;
		const { message } = reply;
		const compactionEntry = projection.branch.findLast(entry => entry.type === "compaction");
		if (compactionEntry && message.timestamp <= Date.parse(compactionEntry.timestamp)) return false;

		const reason = projected?.id === reply.id && recoveryReason(reply, model, projection.branch);
		if (reason) {
			if (message.stopReason === "stop") {
				await this.runAutoCompaction("overflow", model, prepareCompaction(projection, settings));
				return false;
			}
			if (this.overflowRecoveryAttempted) {
				const errorMessage = reason === "overflow"
					? "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model."
					: "Truncated response recovery failed after one compact-and-retry attempt.";
				this.session.emit({ type: "compaction_end", reason: "overflow", aborted: false, errorMessage });
				return false;
			}

			this.overflowRecoveryAttempted = true;
			const retained = this.omitRecoveryAttempt(reply, projection);
			return this.runAutoCompaction("overflow", model, prepareCompaction(retained, settings));
		}

		let contextTokens = message.usage ? calculateContextTokens(message.usage) : 0;
		if (projection.entries.some(entry => entry.sourceEntry.type === "context_edit")) {
			contextTokens = estimateProjectedContextTokens(projection);
		} else if (message.stopReason === "error" || contextTokens === 0) {
			const estimate = estimateContextTokens(this.session.messages);
			if (compactionEntry && estimate.lastUsage && estimate.lastUsage.timestamp <= Date.parse(compactionEntry.timestamp)) return false;
			contextTokens = estimate.tokens;
		}
		if (contextTokens > model.contextWindow - settings.reserveTokens) {
			await this.runAutoCompaction("threshold", model, prepareCompaction(projection, settings));
		}
		return false;
	}

	private async runAutoCompaction(
		reason: "overflow" | "threshold", model: Model<Api>, preparation: CompactionPreparation | undefined,
	): Promise<boolean> {
		if (!preparation) return false;

		const task = this.startSummary(reason);
		try {
			this.session.emit({ type: "compaction_start", reason });
			await this.runCompaction(task, model, preparation);
			this.session.emit({ type: "compaction_end", reason, aborted: false });
			return true;
		} catch (error) {
			const aborted = task.controller.signal.aborted;
			const message = error instanceof Error ? error.message : "compaction failed";
			const prefix = reason === "overflow" ? "Context overflow recovery failed" : "Auto-compaction failed";
			this.session.emit({ type: "compaction_end", reason, aborted,
				...(!aborted && { errorMessage: `${prefix}: ${message}` }) });
			return false;
		} finally {
			this.finishSummary();
		}
	}

	private summaryRequest(task: SummaryTask, current: Model<Api>, customInstructions?: string): SummaryRequest {
		const { kind, controller } = task;
		const { settingsManager, modelRuntime, thinkingLevel } = this.session;
		const { compaction } = settingsManager.session.value;
		const branch = kind === "branchSummary";
		const model = branch ? current : modelRuntime.resolveModel(compaction.model, current);
		return {
			model, thinkingLevel: branch ? thinkingLevel : clampThinkingLevel(model, compaction.thinking_level ?? thinkingLevel),
			signal: controller.signal,
			...(customInstructions !== undefined && { customInstructions }),
			streamFn: this.session.agent.streamFunction,
			retry: settingsManager.getRetrySettings(),
			callbacks: {
				onRetryScheduled: (attempt, maxAttempts, delayMs) => {
					task.retry = { attempt, maxAttempts, retryAt: Date.now() + delayMs };
					this.session.emit({ type: "summarization_retry_scheduled" });
				},
				onRetryAttemptStart: () => {
					if (task.retry) task.retry = { ...task.retry, retryAt: null };
					this.session.emit({ type: "summarization_retry_attempt_start" });
				},
				onRetryFinished: () => {
					task.retry = null;
					this.session.emit({ type: "summarization_retry_finished" });
				},
			},
		};
	}

	finishRetry() {
		if (this.retryAttempt === 0) return;
		this.retryAttempt = 0;
		this.session.emit({ type: "auto_retry_end" });
	}

	private async prepareRetry(reply: Reply, settings: RetryPolicy) {
		const attempt = ++this.retryAttempt;
		const delayMs = retryDelayMs(settings, attempt);
		this.retryAbortController = new AbortController();
		const { signal } = this.retryAbortController;
		try {
			this.omitRecoveryAttempt(reply);
			this.session.emit({ type: "auto_retry_start" });
			await delay(delayMs, undefined, { signal }).catch(error => {
				if (!signal.aborted) throw error;
			});
		} finally {
			this.retryAbortController = undefined;
		}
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
					reserveTokens: settingsManager.session.value.branch_summary.reserve_tokens,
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
		const { branch } = this.session.refreshContext();
		this.session.mcp.current?.selection.restore(branch);
		this.session.thinkingPreferences.restore(branch);
		this.session.selection.restore(branch);
		return editorText;
	}

	getContextUsage() {
		const contextWindow = this.session.model?.contextWindow ?? 0;
		if (contextWindow <= 0) return undefined;
		return contextUsage(this.session.sessionManager.buildSessionProjection(), contextWindow);
	}
}
