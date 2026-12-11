import { WorkspaceMcpRuntime } from "./mcp.ts";
import { ThinkingLevelPreferences } from "../../thinking-level/preferences.ts";
import { SessionTitle } from "../../auto-title/session.ts";
import { generateTitle } from "../../auto-title/generate.ts";
import type { Agent, AgentEvent, AgentMessage, AgentState, ThinkingLevel } from "@earendil-works/pi-agent-core";
import { type Api, getCurrentSystemMessage, getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import {
	type AssistantMessage, type ImageContent, type Model, type SystemMessage, type TextContent,
	clampThinkingLevel, cleanupSessionResources, getSupportedThinkingLevels, modelsAreEqual, resetApiProviders,
} from "@earendil-works/pi-ai/compat";
import type { NormalizedBuildSystemPromptOptions, SessionStartEvent } from "@earendil-works/pi-coding-agent";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import type { BeforeAgentStartTrigger } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/runner.js";
import { combineUsage } from "./usage-totals.ts";
import {
	findLatestResponse, getBranchSelection,
	getVirtualModelState, isVirtualModel, VIRTUAL_MODEL_STATE_ENTRY, type VirtualModelStateData,
} from "../../model-services/virtual-models.ts";
import { convertToLlm } from "../../session/convert.ts";
import type { SessionManager } from "../../session/manager.ts";
import type { CustomMessage } from "../../session/messages.ts";
import type { SessionEntry } from "../../session/types.ts";
import { normalizeBuildSystemPromptOptions } from "../../system-prompt/options.ts";
import type { PromptWorkspace } from "../../system-prompt/service.ts";
import { DEFAULT_TOOL_NAMES } from "../../tool-defaults/selection.ts";
import type { CacheWarmer } from "../cache-warmer.ts";
import type { CacheWarmingMode } from "../cache-warming-mode.ts";
import { sdkManager } from "../sdk-session-store.ts";
import { persistMessage, projectRequest, runSessionTurn } from "../session-turn.ts";
import { readCurrentSystemPrompt } from "../../system-prompt/current.ts";
import { SessionShell } from "./bash.ts";
import { SessionBindings } from "./bindings.ts";
import type { SessionModelConfig } from "../../model-services/session-config.ts";
import { modelOptions } from "../../model-services/schema.ts";
import type { WorkspaceSettings } from "../settings.ts";
import { SessionInput } from "./input.ts";
import { bindWorkspaceExecution } from "./workspace-tools.ts";
import { SessionSelection } from "./selection.ts";
import { SessionTools } from "./loadout.ts";
import { SessionRecovery } from "./recovery.ts";
import type { PromptOptions, AgentSessionEvent, AgentSessionEventListener, SessionConfig } from "./types.ts";

export class WorkspaceSession {
	tools: ReturnType<typeof bindWorkspaceExecution>;
	private readonly toolBindings: SessionConfig["tools"];
	readonly loadout: SessionTools;
	readonly selection: SessionSelection;
	readonly recovery = new SessionRecovery(this);
	readonly title: SessionTitle;
	readonly mcp: WorkspaceMcpRuntime;
	readonly input: SessionInput;
	readonly bash = new SessionShell(this);
	readonly bindings: SessionBindings;
	readonly agent: Agent;
	readonly sessionManager: SessionManager;
	readonly settingsManager: WorkspaceSettings;
	scopedModels: Array<{ model: Model<Api>; thinkingLevel?: ThinkingLevel }>;

	private readonly unsubscribeAgent: () => void;
	private inputLifetime = new AbortController();
	private eventListeners = new Set<AgentSessionEventListener>();
	private isAgentRunActive = false;
	preparingInputs = 0;
	abortRequested = false;
	private idleWaitPromise: Promise<void> | undefined;
	private resolveIdleWait: (() => void) | undefined;
	private pendingNextTurnMessages: CustomMessage[] = [];
	private pendingCustomMessages: CustomMessage[] = [];
	private readonly initialEvent: SessionStartEvent;
	private preferences = new ThinkingLevelPreferences({ appendEntry: (type, data) => this.appendEntry(type, data),
		getThinkingLevel: () => this.thinkingLevel, setThinkingLevel: level => this.setThinkingLevel(level) });
	restoreThinking() { this.preferences.restore(this.sessionManager.getBranch(), this.model); }
	private isEmittingAgentSettled = false;
	private readonly deferredSettledActions: Array<() => Promise<void>> = [];
	readonly resources: SessionConfig["resources"];
	private readonly reloadResources: SessionConfig["reloadResources"];
	readonly cwd: string;
	private readonly performance: SessionConfig["performance"];

	readonly modelRuntime: SessionConfig["modelRuntime"];
	private readonly modelConfig: SessionModelConfig;
	private readonly cacheWarmer: CacheWarmer;
	private requestPrompt: string | undefined;
	private runSystemPromptOptions: NormalizedBuildSystemPromptOptions | undefined;

	constructor(config: SessionConfig, private workspace: PromptWorkspace) {
		this.input = new SessionInput(this, config.projectSkills);
		this.agent = config.agent;
		this.loadout = new SessionTools(this);
		this.sessionManager = config.sessionManager;
		this.settingsManager = config.settingsManager;
		this.scopedModels = config.scopedModels;
		this.resources = config.resources;
		this.reloadResources = config.reloadResources;

		this.cwd = config.cwd;
		this.modelRuntime = config.modelRuntime;
		this.modelConfig = config.modelConfig;
		this.cacheWarmer = config.cacheWarmer;
		this.mcp = new WorkspaceMcpRuntime(this, config.workspaceMcp, config.mcp);
		this.cacheWarmer.onWarmed = (entry) => this.emit({ type: "entry_appended", entry });
		this.performance = config.performance;

		this.initialEvent = config.sessionStartEvent;
		this.bindings = new SessionBindings(this, config.tools, config.presentation, config.discoverResources);
		this.title = new SessionTitle({
			name: () => this.sessionName, rename: name => this.setSessionName(name),
			hasUserHistory: () => this.sessionManager.getEntries().some(entry => entry.type === "message" && entry.message.role === "user"),
			branchMessages: () => this.sessionManager.getBranch().flatMap(entry => entry.type === "message" ? [entry.message] : []),
			generate: (options, messages, signal) => generateTitle(options, messages, { model: this.model, modelRegistry: {
				getAll: () => [...this.modelRuntime.getModels()], streamSimple: this.modelRuntime.stream,
			} }, signal, message => this.emit({ type: "entry_appended", entry: this.sessionManager.appendUsage("auto_title", message.provider, message.responseModel ?? message.model, message.usage) })),
			warn: message => this.bindings.notify(message, "warning"),
		}, config.title);
		this.toolBindings = config.tools;
		this.tools = bindWorkspaceExecution(this, this.toolBindings);
		this.selection = new SessionSelection(this, config.tools.workspace, config.tools.presentation.ui);

		this.unsubscribeAgent = this.agent.subscribe(this.handleAgentEvent);
		this.loadout.installAgentToolHooks();
		this.installAgentNextTurnRefresh();
		this.installAgentRequestProjection();

		this.loadout.installHiddenDeclarationsProjection();
		this.installPromptProjection();

		this.bindRuntime(config.initialActiveToolNames);
		this.loadout.restoreToolsFromTranscript();
	}

	async start(event = this.initialEvent, previousTools?: string[]) {
		await this.bindings.start(event);
		await this.selection.initialize(previousTools);
	}

	private recordSelection(): void {
		const branch = this.sessionManager.getBranch();
		this.recordModelSelection(branch);
		this.recordThinkingLevel(branch);
	}

	private recordModelSelection(branch: SessionEntry[]): void {
		const model = this.model;
		if (!model) return;
		const getModel = (provider: string, modelId: string) => this.modelRuntime.getModel(provider, modelId);
		const recorded = getBranchSelection(branch, getModel);
		if (!recorded || (recorded.provider === model.provider && recorded.modelId === model.id)) return;
		const recordedModel = getModel(recorded.provider, recorded.modelId);
		if (!isVirtualModel(model) && !(recordedModel && isVirtualModel(recordedModel))) return;
		this.sessionManager.appendModelChange(model.provider, model.id);
	}

	private recordThinkingLevel(branch: SessionEntry[]): void {
		const recorded = branch.findLast((entry) => entry.type === "thinking_level_change");
		if (!recorded) return;
		const recordedLevel = recorded.thinkingLevel as ThinkingLevel;
		const availableLevels = this.getAvailableThinkingLevels();
		const effective = availableLevels.includes(recordedLevel)
			? recordedLevel
			: this.model ? clampThinkingLevel(this.model, recordedLevel) : "off";
		if (effective === this.thinkingLevel) return;
		this.sessionManager.appendThinkingLevelChange(this.thinkingLevel);
	}

	private installAgentRequestProjection(): void {
		this.agent.prepareRequest = async (request, signal) => {
			const failed = this.recovery.failedResponse;
			this.recovery.failedResponse = undefined;
			let context = projectRequest(this.sessionManager, request.context, this.agent);
			const { model, thinkingLevel } = this.agent.state;
			if (!isVirtualModel(model)) return { context, model, thinkingLevel };

			const lastResponse = context.messages.findLastIndex((message) => message.role === "assistant");
			const userTurn = context.messages.slice(lastResponse + 1).some((message) => message.role === "user");
			const state = getVirtualModelState(this.sessionManager.getBranch(), model.provider, model.id);
			const route = await this.modelRuntime.resolveModel(model, convertToLlm(context.messages), {
				reason: failed ? "retry" : userTurn ? "user" : "continuation",
				thinkingLevel,
				...(signal && { signal }),
				...(failed && { failed }),
				state,
			});
			if (route.state !== undefined && route.state !== state) {
				const data: VirtualModelStateData = { provider: model.provider, modelId: model.id, state: route.state };
				const entry = this.sessionManager.getEntry(
					this.sessionManager.appendCustomEntry(VIRTUAL_MODEL_STATE_ENTRY, data),
				);
				if (entry) this.emit({ type: "entry_appended", entry });
			}

			if (this.recovery.exceedsCompactionThreshold(route.model, this.sessionManager.buildSessionProjection())) {
				await this.recovery.runAutoCompaction("threshold", false);
				context = projectRequest(this.sessionManager, request.context, this.agent);
			}
			return { context, model: route.model, thinkingLevel: route.thinkingLevel };
		};
	}

	private installAgentNextTurnRefresh(): void {
		this.agent.prepareNextTurnWithContext = async turn => {
			const nextContext = await this.recovery.compactBeforeNextAssistantResponse(turn.context);
			const base = this.loadout.promptOptions;
			const runOptions = this.runSystemPromptOptions ?? base;
			const options = normalizeBuildSystemPromptOptions({
				...runOptions,
				selectedTools: this.loadout.getActiveToolNames(),
				toolSnippets: { ...base.toolSnippets, ...runOptions.toolSnippets },
				toolGuidelines: { ...base.toolGuidelines, ...runOptions.toolGuidelines },
			});
			const updateMessage = this.loadout.preparePatch(options, nextContext.messages);

			this.runSystemPromptOptions = options;

			return {
				context: {
					...nextContext,
					tools: this.agent.state.tools.slice(),
				},
				...(updateMessage && { messages: [updateMessage] }),
				model: this.agent.state.model,
				thinkingLevel: this.agent.state.thinkingLevel,
			};
		};
	}

	emit(event: AgentSessionEvent): void {
		for (const listener of this.eventListeners) listener(event);
	}

	private getIdleWaitPromise(): Promise<void> {
		if (!this.idleWaitPromise) {
			this.idleWaitPromise = new Promise((resolve) => {
				this.resolveIdleWait = resolve;
			});
		}
		return this.idleWaitPromise;
	}

	resolveIdle(): void {
		if (!this.isIdle || this.isEmittingAgentSettled || !this.resolveIdleWait) {
			return;
		}
		const resolve = this.resolveIdleWait;
		this.idleWaitPromise = undefined;
		this.resolveIdleWait = undefined;
		resolve();
	}

	private async emitAgentSettled(): Promise<void> {
		this.cacheWarmer.onAgentSettled();
		this.isAgentRunActive = false;
		this.isEmittingAgentSettled = true;
		try {
			const aborted = this.abortRequested;
			this.bindings.settled(aborted);
			this.emit({ type: "agent_settled", aborted });
		} finally {
			this.isEmittingAgentSettled = false;
		}

		const deferred = this.deferredSettledActions.splice(0);
		if (deferred.length > 0) {
			try {
				for (const action of deferred) await action();
			} finally {
				this.resolveIdle();
			}
			return;
		}
		this.resolveIdle();
	}

	private handleAgentEvent = async (event: AgentEvent): Promise<void> => {
		if (event.type === "agent_start" && this.abortRequested) this.agent.abort();

		if (this.loadout.nestedToolCalls) {
			if (event.type === "message_start" && event.message.role === "toolResult") {
				const message = event.message;
				const summary = this.loadout.nestedToolCalls.takeRecord(message.toolCallId);
				if (summary?.calls) message.nestedCalls = summary.calls;
				if (summary?.usage) {
					message.usage = message.usage ? combineUsage(message.usage, summary.usage) : summary.usage;
				}
			} else if (event.type === "agent_end") {
				this.loadout.nestedToolCalls.clear();
			}
		}

		if (event.type === "message_start" && event.message.role === "user") {
			this.recovery.overflowRecoveryAttempted = false;
			await this.input.deliver(event.message);
			this.title.userMessage(event.message.timestamp);
		}

		if (event.type === "turn_start") { this.performance.reset(); await this.mcp.current?.turnStart(); }
		if (event.type === "message_start" && event.message.role === "assistant") this.performance.startMessage();
		if (event.type === "message_update" && event.message.role === "assistant") this.performance.updateMessage(event.message, event.assistantMessageEvent);
		if (event.type === "message_end" && event.message.role === "assistant") this.performance.endMessage(event.message);
		await this.bindings.forward(event);
		this.emit(event.type === "agent_end" ? { ...event, willRetry: this.recovery.willRetryAfterAgentEnd(event) } : event);

		if (event.type === "message_end") {
			const entryId = persistMessage(this.sessionManager, event.message);
			this.recovery.acceptMessage(event.message, entryId);
		}

		if (event.type === "turn_end") {
			this.flushPendingCustomMessages();
		}
	};

	findLastAssistantMessage(): AssistantMessage | undefined {
		return this.messages.findLast(message => message.role === "assistant");
	}

	subscribe(listener: AgentSessionEventListener): () => void {
		this.eventListeners.add(listener);
		return () => this.eventListeners.delete(listener);
	}

	dispose(): void {
		this.title.close();
		this.inputLifetime.abort();
		this.unsubscribeAgent();
		this.eventListeners.clear();
		delete this.cacheWarmer.onWarmed;
		this.cacheWarmer.cancel();
		cleanupSessionResources(this.sessionId);
	}

	get state(): AgentState {
		return this.agent.state;
	}

	get cacheWarmingStatus() {
		return this.cacheWarmer.status;
	}

	setCacheWarmingMode(mode: CacheWarmingMode): void {
		this.settingsManager.setCacheWarmingMode(mode);
		this.cacheWarmer.onModeChanged();
	}

	get model(): Model<Api> | undefined {
		return this.agent.state.model;
	}

	get thinkingLevel(): ThinkingLevel {
		return this.agent.state.thinkingLevel;
	}

	get routedModel(): { model: Model<Api>; thinkingLevel?: ThinkingLevel } | undefined {
		if (!this.model || !isVirtualModel(this.model)) return undefined;
		const latest = findLatestResponse(this.agent.state.messages);
		const model = latest && this.modelRuntime.getPhysicalModel(latest.provider, latest.model);
		return model && { model, ...(latest?.thinkingLevel && { thinkingLevel: latest.thinkingLevel }) };
	}

	get isStreaming(): boolean {
		return this.isAgentRunActive;
	}

	get isIdle(): boolean {
		return !this.isAgentRunActive && !this.recovery.isCompacting && this.preparingInputs === 0;
	}

	get systemPrompt(): string {
		return this.requestPrompt ?? this.agent.state.systemPrompt;
	}

	readSystemPrompt() {
		return readCurrentSystemPrompt({ cwd: this.cwd, sessionManager: this.sessionManager, isIdle: () => this.requestPrompt === undefined,
			getSystemPrompt: () => this.systemPrompt, getSystemPromptOptions: () => {
				const options = this.loadout.promptOptions;
				this.loadout.prepareScriptDirectory(options, false);
				const section = this.mcp.current?.preview();
				if (section) options.sections.mcp_servers = section;
				return options;
			},
			isProjectTrusted: () => this.settingsManager.isProjectTrusted(),
		}, this.workspace);
	}

	get messages(): AgentMessage[] {
		return this.agent.state.messages;
	}

	get steeringMode(): "all" | "one-at-a-time" {
		return this.agent.steeringMode;
	}

	get followUpMode(): "all" | "one-at-a-time" {
		return this.agent.followUpMode;
	}

	get sessionFile(): string | undefined {
		return this.sessionManager.getSessionFile();
	}

	get sessionId(): string {
		return this.sessionManager.getSessionId();
	}

	get sessionName(): string | undefined {
		return this.sessionManager.getSessionName();
	}

	setScopedModels(scopedModels: Array<{ model: Model<Api>; thinkingLevel?: ThinkingLevel }>): void {
		this.scopedModels = scopedModels;
	}

	get promptTemplates() {
		return [...this.resources.prompts.values()];
	}

	private installPromptProjection(): void {
		const previousTransformContext = this.agent.transformContext;
		this.agent.transformContext = async (messages, signal) => {
			const transformed = previousTransformContext ? await previousTransformContext(messages, signal) : messages;
			const forced = this.runSystemPromptOptions?.forceSystemPrompt;
			if (forced === undefined) {
				this.requestPrompt = getCurrentSystemPrompt(transformed);
				return transformed;
			}
			this.requestPrompt = forced;
			const current = getCurrentSystemMessage(transformed);
			const head: SystemMessage = {
				role: "system",
				content: forced,
				...(current?.toolsAdded ? { toolsAdded: current.toolsAdded } : {}),
				timestamp: current?.timestamp ?? Date.now(),
			};
			return [head, ...transformed.filter((message) => message.role !== "system")];
		};
	}

	private async startRun(trigger: BeforeAgentStartTrigger): Promise<void> {
		this.isAgentRunActive = true;
		this.abortRequested = false;
		let messages: AgentMessage[];
		try {
			messages = await this.prepareRun(trigger);
		} catch (error) {
			this.isAgentRunActive = false;
			this.bash.flushPendingBashMessages();
			this.flushPendingCustomMessages();
			this.resolveIdle();
			throw error;
		}

		this.bash.flushPendingBashMessages();
		this.flushPendingCustomMessages();

		this.recovery.failedResponse = undefined;
		this.recordSelection();

		this.loadout.pending.clear();
		try {
			if (!this.abortRequested) await runSessionTurn(this.agent, messages, () => this.abortRequested, () => this.recovery.handlePostAgentRun());
		} finally {
			if (this.abortRequested) this.recovery.finishCancelledRetry();
			this.recovery.failedResponse = undefined;
			this.runSystemPromptOptions = undefined;
			this.requestPrompt = undefined;
			this.bash.flushPendingBashMessages();
			this.flushPendingCustomMessages();
			await this.emitAgentSettled();
		}
	}

	private async prepareRun(trigger: BeforeAgentStartTrigger): Promise<AgentMessage[]> {
		const lastAssistant = this.findLastAssistantMessage();
		if (lastAssistant) {
			await this.recovery.checkCompaction(lastAssistant, false);
		}

		const base = this.loadout.promptOptions;
		this.loadout.prepareScriptDirectory(base, true);
		const section = await this.mcp.current?.prepare(this.inputLifetime.signal);
		if (section) base.sections.mcp_servers = section;
		base.selectedTools = this.loadout.getActiveToolNames();
		await this.workspace.prepare(base, { cwd: this.cwd, isProjectTrusted: () => this.settingsManager.isProjectTrusted() });

		const messages: AgentMessage[] = [];
		if (trigger.messageType === "custom") {
			messages.push(trigger.message);
		} else {
			const normalized = await this.input.normalizePromptImages(trigger.images);
			const text =
				normalized.hints.length > 0 ? `${trigger.prompt}\n\n${normalized.hints.join("\n")}` : trigger.prompt;
			messages.push({
				role: "user",
				content: [{ type: "text", text }, ...normalized.images],
				timestamp: Date.now(),
			});
		}

		messages.push(...this.pendingNextTurnMessages);
		this.pendingNextTurnMessages = [];
		const updateMessage = this.loadout.preparePatch(base);
		this.runSystemPromptOptions = base;
		if (updateMessage) messages.unshift(updateMessage);
		return messages;
	}

	async prompt(text: string, options?: PromptOptions): Promise<void> {
		if (this.isEmittingAgentSettled) {
			this.deferredSettledActions.push(async () => await this.prompt(text, options));
			return;
		}
		const { signal } = this.inputLifetime;
		signal.throwIfAborted();
		const expandPromptTemplates = options?.expandPromptTemplates ?? true;

		if (expandPromptTemplates && text.startsWith("/")) {
			const handled = await this.input.tryExecuteCommand(text);
			if (handled) {
				return;
			}
		}

		if (this.recovery.compactionAbortController !== undefined || this.recovery.branchSummaryController !== undefined) {
			throw new Error(
				"Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry.",
			);
		}

		this.preparingInputs++;
		let prepared: { text: string; images: ImageContent[] | undefined } | undefined;
		try {
			prepared = await this.input.preparePrompt(text, options);
			signal.throwIfAborted();
			if (!prepared) return;

			if (this.isStreaming) {
				await this.input.queuePrompt(prepared.text, prepared.images, options);
				return;
			}
			await this.input.validateModelAndAuth();
			signal.throwIfAborted();
		} finally {
			this.preparingInputs--;
			this.resolveIdle();
		}

		if (this.isStreaming) {
			await this.input.queuePrompt(prepared.text, prepared.images, options);
			return;
		}
		this.title.prepare(options?.source === "extension" ? undefined : prepared.text);
		await this.startRun({ messageType: "user", prompt: prepared.text, ...(prepared.images && { images: prepared.images }) });
	}

	async sendCustomMessage<T = unknown>(
		message: Pick<CustomMessage<T>, "customType" | "content" | "display" | "details">,
		options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
	): Promise<void> {
		const appMessage = {
			role: "custom" as const,
			customType: message.customType,

			content: message.content ?? [],
			display: message.display,
			...(message.details !== undefined && { details: message.details }),
			timestamp: Date.now(),
		} satisfies CustomMessage<T>;
		if (options?.deliverAs === "nextTurn") {
			this.pendingNextTurnMessages.push(appMessage);
		} else if (this.isStreaming && options?.triggerTurn !== false) {
			if (options?.deliverAs === "followUp") {
				this.agent.followUp(appMessage);
			} else {
				this.agent.steer(appMessage);
			}
		} else if (options?.triggerTurn) {
			if (this.isEmittingAgentSettled) {
				this.deferredSettledActions.push(async () => await this.sendCustomMessage(message, options));
				return;
			}
			this.title.prepare(undefined);
			await this.startRun({ messageType: "custom", message: appMessage });
		} else if (this.isStreaming) {
			this.pendingCustomMessages.push(appMessage);
		} else {
			this.appendCustomMessage(appMessage);
		}
	}

	private appendCustomMessage(appMessage: CustomMessage): void {
		this.sessionManager.appendCustomMessageEntry(
			appMessage.customType,
			appMessage.content,
			appMessage.display,
			appMessage.details,
		);
		this.recovery.refreshFinalizedContext();
		this.emit({ type: "message_start", message: appMessage });
		this.emit({ type: "message_end", message: appMessage });
	}

	private flushPendingCustomMessages(): void {
		if (this.pendingCustomMessages.length === 0) return;

		const pending = this.pendingCustomMessages;
		this.pendingCustomMessages = [];
		for (const appMessage of pending) {
			this.appendCustomMessage(appMessage);
		}
	}

	async sendUserMessage(
		content: string | (TextContent | ImageContent)[],
		options?: { deliverAs?: "steer" | "followUp"; expandPromptTemplates?: boolean },
	): Promise<void> {
		let text: string;
		let images: ImageContent[] | undefined;

		if (typeof content === "string") {
			text = content;
		} else {
			const textParts: string[] = [];
			images = [];
			for (const part of content) {
				if (part.type === "text") {
					textParts.push(part.text);
				} else {
					images.push(part);
				}
			}
			text = textParts.join("\n");
			if (images.length === 0) images = undefined;
		}

		await this.prompt(text, {
			expandPromptTemplates: options?.expandPromptTemplates ?? false,
			...(options?.deliverAs !== undefined && { streamingBehavior: options?.deliverAs }),
			...(images && { images }),
			source: "extension",
		});
	}

	async abort(): Promise<void> {
		this.inputLifetime.abort();
		this.inputLifetime = new AbortController();
		if (this.isAgentRunActive) {
			this.abortRequested = true;
		}
		this.recovery.abortRetry();
		this.recovery.abortCompaction();
		this.recovery.abortBranchSummary();

		this.agent.abort();
		await this.waitForIdle();
	}

	async waitForIdle(): Promise<void> {
		if (!this.isIdle || this.isEmittingAgentSettled) await this.getIdleWaitPromise();
		await this.agent.waitForIdle();
		await this.loadout.settleNested();
	}

	async setModel(model: Model<Api>, options: { persist?: boolean } = {}): Promise<void> {
		if (!(await this.modelRuntime.checkAuth(model.provider))) {
			throw new Error(`No API key for ${model.provider}/${model.id}`);
		}

		const previousModel = this.model;
		const thinkingLevel = this.settingsManager.getModelThinkingLevel(model.provider, model.id) ?? this.settingsManager.getDefaultThinkingLevel() ?? this.thinkingLevel;
		this.agent.state.model = model;
		this.sessionManager.appendModelChange(model.provider, model.id);
		if (options.persist) {
			this.settingsManager.setDefaultModelAndProvider(model.provider, model.id);
			this.addPersistedDefaultToNonEmptyScope(model);
		}

		this.setThinkingLevel(thinkingLevel);

		if (!modelsAreEqual(previousModel, model)) {
			const provider = this.modelConfig.provider(model.provider);
			const preferred = provider && modelOptions(provider, model.id).defaultThinkingLevel;
			if (preferred !== undefined) this.setThinkingLevel(preferred);
			this.preferences.selectModel(model);
			this.bindings.presence.onModelSelect(model);
		}
	}

	private addPersistedDefaultToNonEmptyScope(model: Model<Api>): void {
		if (this.scopedModels.length === 0) return;
		if (this.scopedModels.some((scoped) => modelsAreEqual(scoped.model, model))) return;

		this.scopedModels = [...this.scopedModels, { model }];

		const enabledModels = this.settingsManager.getEnabledModels();
		if (!enabledModels?.length) return;

		const modelReference = `${model.provider}/${model.id}`;
		if (enabledModels.some((pattern) => pattern.toLowerCase() === modelReference.toLowerCase())) return;
		this.settingsManager.setEnabledModels([...enabledModels, modelReference]);
	}

	setThinkingLevel(level: ThinkingLevel, options: { persist?: boolean } = {}): void {
		const availableLevels = this.getAvailableThinkingLevels();
		const effectiveLevel = availableLevels.includes(level) ? level : this.model ? clampThinkingLevel(this.model, level) : "off";

		const previousLevel = this.agent.state.thinkingLevel;
		const isChanging = effectiveLevel !== previousLevel;

		this.agent.state.thinkingLevel = effectiveLevel;

		if (options.persist) {
			this.settingsManager.setDefaultThinkingLevel(level);
		}

		if (isChanging) {
			this.sessionManager.appendThinkingLevelChange(effectiveLevel);
			this.emit({ type: "thinking_level_changed", level: effectiveLevel });
			this.preferences.selectLevel(effectiveLevel, this.model);
		}
	}

	getAvailableThinkingLevels(): ThinkingLevel[] {
		if (!this.model) return [...MODEL_THINKING_LEVELS];
		return getSupportedThinkingLevels(this.model);
	}

	setSteeringMode(mode: "all" | "one-at-a-time"): void {
		this.agent.steeringMode = mode;
		this.settingsManager.setSteeringMode(mode);
	}

	setFollowUpMode(mode: "all" | "one-at-a-time"): void {
		this.agent.followUpMode = mode;
		this.settingsManager.setFollowUpMode(mode);
	}

	private bindRuntime(activeToolNames: string[]): void {
		this.loadout.bindDiscovery();
		this.loadout.refreshRegistry({ activeToolNames, includeDefaultTools: true });
	}

	async reload(options?: { beforeSessionStart?: () => void | Promise<void> }): Promise<void> {
		if (this.isStreaming) {
			throw new Error("Wait for the current response to finish before reloading.");
		}
		if (this.recovery.isCompacting) {
			throw new Error("Wait for compaction to finish before reloading.");
		}

		await this.loadout.settleNested();
		const previousTools = this.loadout.getActiveToolNames();
		this.title.close();
		await this.mcp.close();
		await this.bindings.close("reload");
		const getDefaultTools = () => this.settingsManager.getDefaultTools() ?? DEFAULT_TOOL_NAMES;
		const previousDefaultTools = new Set(getDefaultTools());
		await this.settingsManager.reload();
		this.agent.steeringMode = this.settingsManager.getSteeringMode();
		this.agent.followUpMode = this.settingsManager.getFollowUpMode();
		resetApiProviders();
		await this.modelConfig.reload();
		await this.reloadResources();

		const addedDefaultTools = getDefaultTools().filter((name) => !previousDefaultTools.has(name));

		for (const name of this.loadout.getActiveToolNames()) this.loadout.pending.add(name);
		this.loadout.restored = new Set(this.loadout.getActiveToolNames());
		this.tools = bindWorkspaceExecution(this, this.toolBindings);
		this.bindRuntime([...this.loadout.getActiveToolNames(), ...addedDefaultTools]);

		await options?.beforeSessionStart?.();
		await this.start({ type: "session_start", reason: "reload" }, previousTools);
	}

	appendEntry(customType: string, data: unknown): void {
		const entry = this.sessionManager.getEntry(this.sessionManager.appendCustomEntry(customType, data));
		if (entry) this.emit({ type: "entry_appended", entry });
	}

	setSessionName(name: string): void {
		this.title.rename();
		this.sessionManager.appendSessionInfo(name);
		const event = { type: "session_info_changed", name: this.sessionManager.getSessionName() } as const;
		this.emit(event);
		this.bindings.presence.onSessionName(event.name);
	}

	async exportToHtml(outputPath?: string, options: { themeName?: string } = {}): Promise<string> {
		const { exportSessionToHtml } = await import("../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/export-html/index.js");
		const { createToolHtmlRenderer } = await import("../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/export-html/tool-renderer.js");
		const { getThemeByName, theme } = await import("../../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js");
		const themeName = [options.themeName, this.settingsManager.getTheme()].find(
			(candidate) => candidate !== undefined && getThemeByName(candidate) !== undefined,
		);

		const { codemodeRenderers } = await import("../../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/codemode/renderer.js");
		const { createMcpToolRenderers } = await import("../../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/tools.js");
		const toolRenderer = createToolHtmlRenderer({
			getToolRenderers: name => {
				const label = this.mcp.rendererLabel(name);
				return name === "codemode" ? codemodeRenderers : this.loadout.getToolDefinition(name) ?? (label ? createMcpToolRenderers(label) : undefined);
			},
			theme,
			cwd: this.sessionManager.getCwd(),
		});

		return await exportSessionToHtml(sdkManager(this.sessionManager), this.state, {
			...(outputPath !== undefined && { outputPath }),
			...(themeName !== undefined && { themeName }),
			toolRenderer,
		});
	}

	getLastAssistantText(): string | undefined {
		const lastAssistant = this.messages
			.slice()
			.reverse()
			.find((m) => {
				if (m.role !== "assistant") return false;
				const msg = m as AssistantMessage;

				if (msg.stopReason !== "stop" && !msg.content.some((c) => c.type === "text" && c.text.trim())) return false;
				return true;
			});

		if (!lastAssistant) return undefined;

		let text = "";
		for (const content of (lastAssistant as AssistantMessage).content) {
			if (content.type === "text") {
				text += content.text;
			}
		}

		return text.trim() || undefined;
	}

}
