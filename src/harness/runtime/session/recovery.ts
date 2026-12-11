import type { AgentContext, AgentEvent, AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import { type Api, contentText, retryDelayMs } from "@earendil-works/pi-ai";
import {
	type AssistantMessage, type Model, type Usage,
	isContextOverflow, isRecoverableLength, isRetryableAssistantError, type RetryCallbacks,
} from "@earendil-works/pi-ai/compat";
import type { CompactionResult, ContextUsage } from "@earendil-works/pi-coding-agent";
import { formatNoModelSelectedMessage } from "../../model-services/auth-guidance.ts";
import type { CompactionPreparation } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/compaction/index.js";
import { estimateContextTokens, calculateContextTokens, estimateProjectedContextTokens, estimateTokens, shouldCompact } from "./context-budget.ts";
import { isVirtualModel } from "../../model-services/virtual-models.ts";
import { setTimeout as delay } from "node:timers/promises";
import { convertToLlm } from "../../session/convert.ts";
import type { BranchSummaryEntry, ContextEditEntry, SessionEntry, SessionProjection } from "../../session/types.ts";
import { sdkManager } from "../sdk-session-store.ts";
import type { WorkspaceSession } from "./workspace-session.ts";

function estimateMessagesTokens(messages: AgentMessage[]): number {
	let tokens = 0;
	for (const message of messages) {
		tokens += estimateTokens(message);
	}
	return tokens;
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

	compactionAbortController: AbortController | undefined = undefined;
	private autoCompactionAbortController: AbortController | undefined = undefined;
	overflowRecoveryAttempted = false;
	branchSummaryController: AbortController | undefined = undefined;
	private retryAbortController: AbortController | undefined = undefined;
	private retryAttempt = 0;
	failedResponse: AssistantMessage | undefined;
	private readonly entryIdsByMessage = new WeakMap<object, string>();
	private lastAssistantMessage: AssistantMessage | undefined;
	acceptMessage(message: AgentMessage, entryId: string | undefined) {
		if (entryId) this.entryIdsByMessage.set(message, entryId);
		if (message.role !== "assistant") return;
		this.lastAssistantMessage = message;
		if (message.stopReason !== "error" && message.stopReason !== "length") this.overflowRecoveryAttempted = false;
		if (message.stopReason !== "error" && this.retryAttempt > 0) {
			this.session.emit({ type: "auto_retry_end", success: true, attempt: this.retryAttempt });
			this.retryAttempt = 0;
		}
	}

	private async summaryModel(
		selectedModel: Model<Api>,
		signal: AbortSignal,
	): Promise<{
		model: Model<Api>;
		thinkingLevel: ThinkingLevel;
	}> {
		return isVirtualModel(selectedModel)
			? await this.session.modelRuntime.resolveModel(selectedModel, convertToLlm(this.session.messages), {
					reason: "direct",
					thinkingLevel: this.session.thinkingLevel,
					signal,
				})
			: { model: selectedModel, thinkingLevel: this.session.thinkingLevel };
	}

	private modelForMessage(message: AssistantMessage): Model<Api> | undefined {
		const model = this.session.model;
		if (model && isVirtualModel(model)) return this.session.modelRuntime.getPhysicalModel(message.provider, message.model);
		return model?.provider === message.provider && model.id === message.model ? model : undefined;
	}

	limitsModel(): Model<Api> | undefined {
		return this.session.routedModel?.model ?? this.session.model;
	}

	exceedsCompactionThreshold(model: Model<Api>, projection: SessionProjection): boolean {
		if (model.contextWindow <= 0) return false;
		return shouldCompact(
			estimateProjectedContextTokens(projection, this.session.sessionManager.getBranch()).tokens,
			model.contextWindow,
			this.session.settingsManager.getCompactionSettings(this.session.model),
		);
	}

	async compactBeforeNextAssistantResponse(context: AgentContext): Promise<AgentContext> {
		const projection = this.session.sessionManager.buildSessionProjection();

		const model = this.session.model;
		if (!model || isVirtualModel(model) || !this.exceedsCompactionThreshold(model, projection)) {
			return { ...context, messages: projection.messages };
		}
		await this.runAutoCompaction("threshold", false);
		return { ...context, messages: this.session.sessionManager.buildSessionProjection().messages };
	}

	refreshFinalizedContext(): void {
		const projection = this.session.sessionManager.buildSessionProjection();
		for (const entry of projection.entries) {
			for (const message of entry.messages) this.entryIdsByMessage.set(message, entry.sourceEntry.id);
		}
		this.session.agent.state.messages = projection.messages;
	}

	willRetryAfterAgentEnd(event: Extract<AgentEvent, { type: "agent_end" }>): boolean {
		if (this.session.abortRequested) return false;
		const settings = this.session.settingsManager.getRetrySettings();
		if (!settings.enabled || this.retryAttempt >= settings.maxRetries) {
			return false;
		}

		for (let i = event.messages.length - 1; i >= 0; i--) {
			const message = event.messages[i];
			if (message?.role === "assistant") {
				return this.isRetryableError(message);
			}
		}
		return false;
	}

	private findPersistedMessageEntryId(message: AgentMessage): string | undefined {
		const mapped = this.entryIdsByMessage.get(message);
		if (mapped) return mapped;
		for (const entry of [...this.session.sessionManager.getBranch()].reverse()) {
			if (entry.type === "message" && entry.message === message) return entry.id;
		}

		const messageIndex = this.session.agent.state.messages.indexOf(message);
		if (messageIndex < 0) return undefined;
		const projection = this.session.sessionManager.buildSessionProjection();
		let projectedIndex = 0;
		for (const entry of projection.entries) {
			for (let i = 0; i < entry.messages.length; i++) {
				if (projectedIndex === messageIndex) {
					this.entryIdsByMessage.set(message, entry.sourceEntry.id);
					return entry.sourceEntry.id;
				}
				projectedIndex++;
			}
		}
		return undefined;
	}

	private omitRecoveryAttempt(message: AssistantMessage): void {
		const toolCallIds = new Set(message.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : [])));

		const entryId = this.findPersistedMessageEntryId(message);
		const messages = this.session.agent.state.messages;
		const index = messages.findIndex(
			(m) => m === message || (entryId !== undefined && this.entryIdsByMessage.get(m) === entryId),
		);
		const toolResults: AgentMessage[] = [];
		for (const m of index < 0 ? [] : messages.slice(index + 1)) {
			if (m.role === "assistant") break;
			if (m.role === "toolResult" && toolCallIds.has(m.toolCallId)) toolResults.push(m);
		}
		const targets = [message, ...toolResults];
		const targetIds = targets.map((target) => this.findPersistedMessageEntryId(target));
		const unresolvedProjectedTarget = targets.some(
			(target, index) => targetIds[index] === undefined && this.session.agent.state.messages.includes(target),
		);
		if (unresolvedProjectedTarget) {
			throw new Error("Cannot persist recovery omission because a projected message has no source entry");
		}
		for (const targetId of targetIds) {
			if (!targetId) continue;
			const editId = this.session.sessionManager.appendContextEdit(targetId, null);
			const entry = this.session.sessionManager.getEntry(editId);
			if (entry) this.session.emit({ type: "entry_appended", entry });
		}
		this.refreshFinalizedContext();
	}

	get isCompacting(): boolean {
		return (
			this.autoCompactionAbortController !== undefined ||
			this.compactionAbortController !== undefined ||
			this.branchSummaryController !== undefined
		);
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
			this.failedResponse = message;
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

	private async runDefaultCompaction(
		preparation: CompactionPreparation,
		model: Model<Api>,
		customInstructions: string | undefined,
		signal: AbortSignal,
		reason: "manual" | "threshold" | "overflow",
	): Promise<CompactionResult> {
		const request = await this.summaryModel(model, signal);
		const { compact } = await import("@earendil-works/pi-coding-agent");
		return compact(
			preparation,
			request.model,
			undefined,
			undefined,
			customInstructions,
			signal,
			request.thinkingLevel,
			this.session.agent.streamFunction,
			undefined,
			this.session.settingsManager.getRetrySettings(),
			this.summarizationRetryCallbacks({ source: "compaction", reason }),
			undefined,
		);
	}

	private clearManualCompactionState(): void {
		this.compactionAbortController = undefined;
		this.session.resolveIdle();
	}

	async compact(customInstructions?: string): Promise<CompactionResult> {
		await this.session.abort();
		this.compactionAbortController = new AbortController();
		this.session.emit({ type: "compaction_start", reason: "manual" });

		try {
			const model = this.session.model;
			if (!model) {
				throw new Error(formatNoModelSelectedMessage());
			}

			const settings = this.session.settingsManager.getCompactionSettings(model);
			const pathEntries = this.session.sessionManager.getBranch();

			const { prepareCompaction } = await import("../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/compaction/index.js");
			const preparation = prepareCompaction(pathEntries, settings);
			if (!preparation) {
				const lastEntry = pathEntries[pathEntries.length - 1];
				if (lastEntry?.type === "compaction") {
					throw new Error("Already compacted");
				}
				throw new Error("Nothing to compact (session too small)");
			}

			const { summary, firstKeptEntryId, tokensBefore, usage, details } = await this.runDefaultCompaction(
				preparation,
				model,
				customInstructions,
				this.compactionAbortController.signal,
				"manual",
			);

			if (this.compactionAbortController.signal.aborted) {
				throw new Error("Compaction cancelled");
			}

			this.session.sessionManager.appendCompaction(summary, firstKeptEntryId, tokensBefore, details, false, usage);
			this.refreshFinalizedContext();
			const estimatedTokensAfter = estimateMessagesTokens(this.session.sessionManager.buildSessionProjection().messages);

			const compactionResult: CompactionResult = {
				summary,
				firstKeptEntryId,
				tokensBefore,
				estimatedTokensAfter,
				...(usage !== undefined && { usage }),
				details,
			};

			this.clearManualCompactionState();
			this.session.emit({
				type: "compaction_end",
				reason: "manual",
				result: compactionResult,
				aborted: false,
				willRetry: false,
			});
			return compactionResult;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const aborted = this.compactionAbortController.signal.aborted;
			const errorMessage = aborted ? undefined : `Compaction failed: ${message}`;
			this.clearManualCompactionState();
			this.session.emit({
				type: "compaction_end",
				reason: "manual",
				result: undefined,
				aborted,
				willRetry: false,
				...(errorMessage !== undefined && { errorMessage }),
			});
			throw error;
		} finally {
			this.clearManualCompactionState();
		}
	}

	abortCompaction(): void {
		this.compactionAbortController?.abort();
		this.autoCompactionAbortController?.abort();
	}

	abortBranchSummary(): void {
		this.branchSummaryController?.abort();
	}

	async checkCompaction(assistantMessage: AssistantMessage, skipAbortedCheck = true): Promise<boolean> {
		const settings = this.session.settingsManager.getCompactionSettings(this.session.model);
		if (!settings.enabled) return false;

		if (skipAbortedCheck && assistantMessage.stopReason === "aborted") return false;

		const messageModel = this.modelForMessage(assistantMessage);
		const sameModel = messageModel !== undefined;
		const contextWindow = (messageModel ?? this.session.model)?.contextWindow ?? 0;

		const compactionEntry = this.session.sessionManager.getBranch().findLast(entry => entry.type === "compaction");
		const assistantIsFromBeforeCompaction =
			compactionEntry !== undefined && assistantMessage.timestamp <= new Date(compactionEntry.timestamp).getTime();
		if (assistantIsFromBeforeCompaction) {
			return false;
		}

		const currentProjection = this.session.sessionManager.buildSessionProjection();
		const assistantEntryId = this.findPersistedMessageEntryId(assistantMessage);
		const assistantIsProjected =
			assistantEntryId === undefined ||
			currentProjection.entries.some(
				(entry) =>
					entry.sourceEntry.id === assistantEntryId &&
					entry.messages.some((message) => message.role === "assistant"),
			);
		const branch = this.session.sessionManager.getBranch();
		const assistantIndex = assistantEntryId ? branch.findIndex((entry) => entry.id === assistantEntryId) : -1;
		const entriesAfterAssistant = assistantIndex >= 0 ? branch.slice(assistantIndex + 1) : [];
		const hasPostAssistantContextEdit = entriesAfterAssistant.some((entry) => entry.type === "context_edit");
		const latestAssistantEdit = entriesAfterAssistant
			.filter(
				(entry): entry is ContextEditEntry => entry.type === "context_edit" && entry.targetId === assistantEntryId,
			)
			.at(-1);
		const assistantRetainedForExplicitRecovery =
			assistantEntryId === undefined ||
			(!entriesAfterAssistant.some((entry) => entry.type === "compaction") &&
				latestAssistantEdit?.replacement !== null);
		const assistantUsageMatchesProjection = assistantIsProjected && !hasPostAssistantContextEdit;
		const explicitOverflow = assistantMessage.stopReason === "error" && isContextOverflow(assistantMessage);
		const contextOverflow =
			sameModel &&
			((explicitOverflow && assistantRetainedForExplicitRecovery) ||
				(assistantUsageMatchesProjection && isContextOverflow(assistantMessage, contextWindow)));
		const recoverableLength =
			sameModel && assistantIsProjected && isRecoverableLength(assistantMessage, messageModel.maxTokens);
		if (contextOverflow || recoverableLength) {
			const willRetry = assistantMessage.stopReason !== "stop";

			if (!willRetry) {
				return await this.runAutoCompaction("overflow", false);
			}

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
					...(errorMessage !== undefined && { errorMessage }),
				});
				return false;
			}

			this.overflowRecoveryAttempted = true;
			this.omitRecoveryAttempt(assistantMessage);
			const retry = await this.runAutoCompaction("overflow", willRetry);
			if (retry) this.failedResponse = assistantMessage;
			return retry;
		}

		let contextTokens: number;
		const projection = currentProjection;
		const hasContextEdits = projection.entries.some((entry) => entry.sourceEntry.type === "context_edit");
		const directContextTokens = assistantMessage.usage ? calculateContextTokens(assistantMessage.usage) : 0;
		if (hasContextEdits) {
			contextTokens = estimateProjectedContextTokens(projection, branch).tokens;
		} else if (assistantMessage.stopReason === "error" || directContextTokens === 0) {
			const messages = this.session.agent.state.messages;
			const estimate = estimateContextTokens(messages);

			if (estimate.lastUsageIndex !== null) {
				const usageMsg = messages[estimate.lastUsageIndex];
				if (
					compactionEntry &&
					usageMsg?.role === "assistant" &&
					usageMsg.timestamp <= new Date(compactionEntry.timestamp).getTime()
				) {
					return false;
				}
			}
			contextTokens = estimate.tokens;
		} else {
			contextTokens = directContextTokens;
		}
		if (shouldCompact(contextTokens, contextWindow, settings)) {
			return await this.runAutoCompaction("threshold", false);
		}
		return false;
	}

	async runAutoCompaction(reason: "overflow" | "threshold", willRetry: boolean): Promise<boolean> {
		const model = this.session.model;
		const settings = this.session.settingsManager.getCompactionSettings(model);
		let abortController: AbortController | undefined;
		let started = false;

		try {
			if (!model) {
				return false;
			}

			const pathEntries = this.session.sessionManager.getBranch();
			const { prepareCompaction } = await import("../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/compaction/index.js");
			const preparation = prepareCompaction(pathEntries, settings);
			if (!preparation) {
				return false;
			}

			abortController = new AbortController();
			this.autoCompactionAbortController = abortController;
			started = true;
			this.session.emit({ type: "compaction_start", reason });
			abortController.signal.throwIfAborted();

			const { summary, firstKeptEntryId, tokensBefore, usage, details } = await this.runDefaultCompaction(
				preparation,
				model,
				undefined,
				abortController.signal,
				reason,
			);
			abortController.signal.throwIfAborted();

			this.session.sessionManager.appendCompaction(summary, firstKeptEntryId, tokensBefore, details, false, usage);
			this.refreshFinalizedContext();
			const estimatedTokensAfter = estimateMessagesTokens(this.session.sessionManager.buildSessionProjection().messages);

			const result: CompactionResult = {
				summary,
				firstKeptEntryId,
				tokensBefore,
				estimatedTokensAfter,
				...(usage !== undefined && { usage }),
				details,
			};
			this.session.emit({ type: "compaction_end", reason, result, aborted: false, willRetry });

			if (willRetry) return true;

			return this.session.agent.hasQueuedMessages();
		} catch (error) {
			const message = error instanceof Error ? error.message : "compaction failed";
			const aborted = abortController?.signal.aborted === true;
			if (started) {
				const errorMessage = aborted
					? undefined
					: reason === "overflow"
						? `Context overflow recovery failed: ${message}`
						: `Auto-compaction failed: ${message}`;
				this.session.emit({
					type: "compaction_end",
					reason,
					result: undefined,
					aborted,
					willRetry: false,
					...(errorMessage !== undefined && { errorMessage }),
				});
			}
			return false;
		} finally {
			if (this.autoCompactionAbortController === abortController) {
				this.autoCompactionAbortController = undefined;
			}
			this.session.resolveIdle();
		}
	}

	setAutoCompactionEnabled(enabled: boolean): void {
		this.session.settingsManager.setCompactionEnabled(enabled);
	}

	get autoCompactionEnabled(): boolean {
		return this.session.settingsManager.getCompactionEnabled();
	}

	private isRetryableError(message: AssistantMessage): boolean {
		if (isContextOverflow(message, (this.modelForMessage(message) ?? this.session.model)?.contextWindow ?? 0)) return false;
		return isRetryableAssistantError(message);
	}

	private summarizationRetryCallbacks(
		source: { source: "branchSummary" } | { source: "compaction"; reason: "manual" | "threshold" | "overflow" },
	): RetryCallbacks {
		return {
			onRetryScheduled: (attempt, maxAttempts, delayMs, errorMessage) => {
				this.session.emit({
					type: "summarization_retry_scheduled",
					attempt,
					maxAttempts,
					delayMs,
					errorMessage,
				});
			},
			onRetryAttemptStart: () => {
				this.session.emit({
					type: "summarization_retry_attempt_start",
					...source,
				});
			},
			onRetryFinished: () => {
				this.session.emit({ type: "summarization_retry_finished" });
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
		if (!settings.enabled) {
			return false;
		}

		this.retryAttempt++;

		if (this.retryAttempt > settings.maxRetries) {
			this.retryAttempt--;
			return false;
		}

		const delayMs = retryDelayMs(settings, this.retryAttempt);

		this.session.emit({
			type: "auto_retry_start",
			attempt: this.retryAttempt,
			maxAttempts: settings.maxRetries,
			delayMs,
			errorMessage: message.errorMessage || "Unknown error",
		});

		this.omitRecoveryAttempt(message);

		this.retryAbortController = new AbortController();
		try {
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

	get autoRetryEnabled(): boolean {
		return this.session.settingsManager.getRetryEnabled();
	}

	setAutoRetryEnabled(enabled: boolean): void {
		this.session.settingsManager.setRetryEnabled(enabled);
	}

	async navigateTree(
		targetId: string,
		options: { summarize?: boolean; customInstructions?: string; replaceInstructions?: boolean; label?: string } = {},
	): Promise<{ editorText?: string; cancelled: boolean; aborted?: boolean; summaryEntry?: BranchSummaryEntry }> {
		if (this.session.isStreaming || this.session.preparingInputs > 0) {
			throw new Error("Wait for the current response to finish before navigating the session tree.");
		}
		if (this.isCompacting) {
			throw new Error(
				"Wait for the current compaction or tree navigation to finish before navigating the session tree.",
			);
		}

		const oldLeafId = this.session.sessionManager.getLeafId();
		const targetEntry = this.session.sessionManager.getEntry(targetId);
		if (!targetEntry) {
			throw new Error(`Entry ${targetId} not found`);
		}
		const { newLeafId, editorText } = resolveTreeNavigationTarget(targetEntry);

		if (targetId === oldLeafId && newLeafId === targetId) {
			return { cancelled: false };
		}

		const model = this.session.model;
		if (options.summarize && !model) {
			throw new Error("No model available for summarization");
		}

		const { customInstructions, replaceInstructions, label } = options;
		const abortController = new AbortController();
		this.branchSummaryController = abortController;

		try {
			let summaryText: string | undefined;
			let summaryDetails: unknown;
			let summaryUsage: Usage | undefined;
			if (model && options.summarize) {
				const { collectEntriesForBranchSummary, generateBranchSummary } = await import("@earendil-works/pi-coding-agent");
				const { entries } = collectEntriesForBranchSummary(sdkManager(this.session.sessionManager), oldLeafId, newLeafId);
				if (entries.length) {
					const signal = abortController.signal;
					const branchSummarySettings = this.session.settingsManager.getBranchSummarySettings();
					const result = await generateBranchSummary(entries, {
						...(await this.summaryModel(model, signal)),
						signal,
						...(customInstructions !== undefined && { customInstructions }),
						...(replaceInstructions !== undefined && { replaceInstructions }),
						reserveTokens: branchSummarySettings.reserveTokens,
						streamFn: this.session.agent.streamFunction,
						retry: this.session.settingsManager.getRetrySettings(),
						callbacks: this.summarizationRetryCallbacks({ source: "branchSummary" }),
					});
					if (result.aborted) {
						return { cancelled: true, aborted: true };
					}
					if (result.error) {
						throw new Error(result.error);
					}
					summaryText = result.summary;
					summaryUsage = result.usage;
					summaryDetails = {
						readFiles: result.readFiles || [],
						modifiedFiles: result.modifiedFiles || [],
					};
				}
			}

			let summaryEntry: BranchSummaryEntry | undefined;
			if (summaryText) {
				const summaryId = this.session.sessionManager.branchWithSummary(
					newLeafId,
					summaryText,
					summaryDetails,
					false,
					summaryUsage,
				);
				summaryEntry = this.session.sessionManager.getEntry(summaryId) as BranchSummaryEntry;

				if (label) {
					this.session.sessionManager.appendLabelChange(summaryId, label);
				}
			} else if (newLeafId === null) {
				this.session.sessionManager.resetLeaf();
			} else {
				this.session.sessionManager.branch(newLeafId);
			}

			if (label && !summaryText) {
				this.session.sessionManager.appendLabelChange(targetId, label);
			}

			this.refreshFinalizedContext();
			this.session.loadout.restoreToolsFromTranscript();
			this.session.mcp.tools?.restore(this.session.sessionManager);

			this.branchSummaryController = undefined;
			this.session.restoreThinking();
			this.session.selection.navigated();

			return { ...(editorText !== undefined && { editorText }), cancelled: false, ...(summaryEntry && { summaryEntry }) };
		} finally {
			if (this.branchSummaryController === abortController) {
				this.branchSummaryController = undefined;
			}
			this.session.resolveIdle();
		}
	}

	getContextUsage(): ContextUsage | undefined {
		const model = this.limitsModel();
		if (!model) return undefined;

		const contextWindow = model.contextWindow ?? 0;
		if (contextWindow <= 0) return undefined;

		const projection = this.session.sessionManager.buildSessionProjection();
		const branch = this.session.sessionManager.getBranch();
		const latestCompaction = branch.findLast(entry => entry.type === "compaction");

		if (latestCompaction) {
			const projectedAssistants = new Set(
				projection.entries.flatMap((entry) =>
					entry.messages.some(
						(message) =>
							message.role === "assistant" &&
							message.stopReason !== "aborted" &&
							message.stopReason !== "error" &&
							calculateContextTokens(message.usage) > 0,
					)
						? [entry.sourceEntry.id]
						: [],
				),
			);
			const compactionIndex = branch.findIndex((entry) => entry.id === latestCompaction.id);
			const hasPostCompactionUsage = branch
				.slice(compactionIndex + 1)
				.some((entry) => projectedAssistants.has(entry.id));
			if (!hasPostCompactionUsage) return { tokens: null, contextWindow, percent: null };
		}

		const estimate = estimateProjectedContextTokens(projection, branch);
		const percent = (estimate.tokens / contextWindow) * 100;

		return {
			tokens: estimate.tokens,
			contextWindow,
			percent,
		};
	}
}
