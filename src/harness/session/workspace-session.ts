import { WorkspaceMcpRuntime } from "./tools/mcp.ts";
import { ThinkingLevelPreferences } from "../models/selection/thinking-preferences.ts";
import { SessionTitle } from "./auto-title/session.ts";
import { generateTitle } from "./auto-title/generate.ts";
import type { Agent, AgentEvent, AgentMessage, AgentState, QueueMode, ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
	type Api, type AssistantMessage, type Model, type UserMessage, clampThinkingLevel, cleanupSessionResources,
	contentText, getCurrentSystemPrompt, getSupportedThinkingLevels, modelsAreEqual,
} from "@earendil-works/pi-ai";
import { applyPersistedToolPruning } from "../context/prune/state.ts";
import { SKILL_CONTEXT_MESSAGE, type SkillLoadResult } from "../context/skills/types.ts";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import type { SessionManager } from "./history/manager.ts";
import type { CustomMessage } from "./history/messages.ts";
import type { SessionEntry } from "./history/types.ts";
import { DEFAULT_TOOL_NAMES } from "../tools/defaults/selection.ts";
import type { CacheWarmingMode } from "../models/requests/cache-warming-mode.ts";
import { readCurrentSystemPrompt } from "../context/system-prompt/current.ts";
import { SessionShell } from "./turn/bash.ts";
import { SessionBindings } from "./observers.ts";
import { resolveModelScope } from "../models/selection/scope.ts";
import { defaultThinkingLevel, selectSessionModel } from "../models/selection/session.ts";
import type { WorkspaceSettings } from "./settings/workspace.ts";
import { selectSkills } from "../context/skills/loader.ts";
import { SessionInput } from "./turn/input.ts";
import { bindWorkspaceExecution } from "./tools/execution.ts";
import { SessionSelection } from "./tools/selection.ts";
import { SessionTools } from "./tools/loadout.ts";
import { SessionRecovery } from "./recovery.ts";
import type { AgentSessionEvent, AgentSessionEventListener } from "./events.ts";
import type { PromptOptions, SessionConfig } from "./options.ts";

export class WorkspaceSession {
	tools: ReturnType<typeof bindWorkspaceExecution>;
	readonly loadout: SessionTools;
	readonly selection: SessionSelection;
	readonly recovery = new SessionRecovery(this);
	readonly title: SessionTitle | undefined;
	readonly mcp: WorkspaceMcpRuntime;
	readonly input: SessionInput;
	readonly bash = new SessionShell(this);
	readonly bindings: SessionBindings;
	readonly agent: Agent;
	readonly sessionManager: SessionManager;
	readonly settingsManager: WorkspaceSettings;

	private readonly unsubscribeAgent: () => void;
	private inputLifetime = new AbortController();
	private eventListeners = new Set<AgentSessionEventListener>();
	private isAgentRunActive = false;
	preparingInputs = 0;
	abortRequested = false;
	private idleWait: PromiseWithResolvers<void> | undefined;
	private pendingCustomMessages: CustomMessage[] = [];
	private readonly preferences = new ThinkingLevelPreferences(this);
	private isEmittingAgentSettled = false;
	private readonly deferredSettledActions: Array<() => Promise<void>> = [];
	readonly resources: SessionConfig["resources"];
	readonly cwd: string;
	readonly modelRuntime: SessionConfig["modelRuntime"];
	private requestPrompt: string | undefined;

	constructor(private readonly config: SessionConfig) {
		const { host, workspace, cacheWarmer } = config;
		this.input = new SessionInput(this);
		this.agent = config.agent;
		this.loadout = new SessionTools(this);
		this.sessionManager = config.sessionManager;
		this.settingsManager = config.settingsManager;
		this.resources = config.resources;
		this.cwd = config.cwd;
		this.modelRuntime = config.modelRuntime;
		this.mcp = new WorkspaceMcpRuntime(this, workspace.mcp, config.mcp);
		cacheWarmer.onStatusChanged = () => this.emit({ type: "cache_warming_changed" });
		cacheWarmer.onWarmed = (entry) => this.emit({ type: "entry_appended", entry });

		this.bindings = new SessionBindings(this, config);
		if (host.kind === "gui") this.title = new SessionTitle({
			name: () => this.sessionName, rename: name => this.setSessionName(name),
			hasUserHistory: () => this.sessionManager.getEntries().some(entry => entry.type === "message" && entry.message.role === "user"),
			branchMessages: () => this.sessionManager.getBranch().flatMap(entry => entry.type === "message" ? [entry.message] : []),
			generate: (options, messages, signal) => generateTitle(options, messages, this.tools.context(), signal, message => {
				const entry = this.sessionManager.appendUsage("auto_title", message.provider, message.responseModel ?? message.model, message.usage);
				this.emit({ type: "entry_appended", entry });
			}),
			warn: message => this.bindings.notify(message, "warning"),
		}, { ...host.title, signal: config.signal });
		this.tools = bindWorkspaceExecution(this, this.config);
		this.selection = new SessionSelection(this, workspace, host.ui);

		this.unsubscribeAgent = this.agent.subscribe(this.handleAgentEvent);
		this.loadout.installAgentToolHooks();
		this.installAgentHooks();
		this.bindRuntime(config.initialActiveToolNames);
	}

	async start(event = this.config.sessionStartEvent, previousTools?: string[]) {
		await this.bindings.start(event);
		if (this.config.host.kind === "gui") await this.selection.initialize(previousTools);
	}

	private recordThinkingLevel(branch: SessionEntry[]): void {
		const recorded = branch.findLast((entry) => entry.type === "thinking_level_change");
		if (!recorded) return;
		const level = MODEL_THINKING_LEVELS.find(value => value === recorded.thinkingLevel);
		const model = this.model;
		const effective = model && level ? clampThinkingLevel(model, level) : level ?? "off";
		if (effective === this.thinkingLevel) return;
		this.sessionManager.appendThinkingLevelChange(this.thinkingLevel);
	}

	private installAgentHooks() {
		this.agent.prepareRequest = ({ context }) => {
			const { tools, model, thinkingLevel } = this.agent.state;
			const { messages } = this.sessionManager.buildSessionProjection();
			return { context: { ...context, messages, tools: tools.slice() }, model, thinkingLevel };
		};
		this.agent.transformContext = async messages => {
			const pruned = applyPersistedToolPruning(messages, this.sessionManager.getBranch());
			const visible = this.loadout.filterHiddenDeclarations(pruned);
			this.requestPrompt = getCurrentSystemPrompt(visible);
			return visible;
		};
	}

	emit(event: AgentSessionEvent): void {
		for (const listener of this.eventListeners) listener(event);
	}

	resolveIdle(): void {
		if (!this.isIdle || this.isEmittingAgentSettled) return;
		this.idleWait?.resolve();
		this.idleWait = undefined;
	}

	private async emitAgentSettled(): Promise<void> {
		this.config.cacheWarmer.onAgentSettled();
		this.isAgentRunActive = false;
		this.isEmittingAgentSettled = true;
		try {
			const aborted = this.abortRequested;
			this.bindings.settled(aborted);
			this.emit({ type: "agent_settled", aborted });
		} finally {
			this.isEmittingAgentSettled = false;
		}

		try {
			for (const action of this.deferredSettledActions.splice(0)) await action();
		} finally {
			this.resolveIdle();
		}
	}

	private handleAgentEvent = async (event: AgentEvent): Promise<void> => {
		const { performance } = this.config;
		switch (event.type) {
			case "agent_start":
				if (this.abortRequested) this.agent.abort();
				break;
			case "turn_start":
				performance.reset();
				await this.mcp.current?.turnStart();
				break;
			case "message_start": {
				const { message } = event;
				if (message.role === "user") {
					this.recovery.overflowRecoveryAttempted = false;
					await this.input.deliver(message);
					this.title?.userMessage(message.timestamp);
				} else if (message.role === "assistant") {
					performance.startMessage();
				} else if (message.role === "toolResult") {
					this.loadout.nestedToolCalls.attachTo(message);
				}
				break;
			}
			case "message_update":
				if (event.message.role === "assistant") performance.updateMessage(event.message, event.assistantMessageEvent);
				break;
			case "message_end":
				if (event.message.role === "assistant") performance.endMessage(event.message);
				break;
			case "agent_end":
				this.loadout.nestedToolCalls.clear();
				break;
		}
		await this.bindings.forward(event);
		this.emit(event.type === "agent_end" ? { ...event, willRetry: this.recovery.willRetryAfterAgentEnd(event) } : event);

		if (event.type === "message_end") {
			const { message } = event;
			if (message.role === "user" || message.role === "system" || message.role === "assistant" || message.role === "toolResult") {
				const entry = this.sessionManager.appendMessage(message);
				this.recovery.acceptMessage(message, entry.id);
			}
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
		this.title?.close();
		this.inputLifetime.abort();
		this.unsubscribeAgent();
		this.eventListeners.clear();
		delete this.config.cacheWarmer.onStatusChanged;
		delete this.config.cacheWarmer.onWarmed;
		this.config.cacheWarmer.cancel();
		cleanupSessionResources(this.sessionId);
	}

	get state(): AgentState {
		return this.agent.state;
	}

	get cacheWarmingStatus() {
		return this.config.cacheWarmer.status;
	}

	setCacheWarmingMode(mode: CacheWarmingMode): void {
		this.settingsManager.setCacheWarmingMode(mode);
		this.config.cacheWarmer.onModeChanged();
	}

	get model(): Model<Api> | undefined {
		const { provider, id } = this.agent.state.model;
		return this.modelRuntime.getModel(provider, id);
	}

	get thinkingLevel(): ThinkingLevel {
		return this.agent.state.thinkingLevel;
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
		return readCurrentSystemPrompt({
			cwd: this.cwd,
			live: this.requestPrompt,
			sessionManager: this.sessionManager,
			isProjectTrusted: () => this.settingsManager.isProjectTrusted(),
			promptOptions: () => this.loadout.promptOptions(false),
		}, this.config.workspace.prompt);
	}

	get messages(): AgentMessage[] {
		return this.agent.state.messages;
	}

	get steeringMode(): QueueMode {
		return this.agent.steeringMode;
	}

	get followUpMode(): QueueMode {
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

	get skills() {
		return selectSkills([...this.resources.skills.values()], this.settingsManager, this.config.workspace.project);
	}

	get promptTemplates() {
		return [...this.resources.prompts.values()];
	}

	private flushPendingMessages() {
		this.bash.flushPendingBashMessages();
		this.flushPendingCustomMessages();
	}

	private async startRun(input: UserMessage): Promise<void> {
		this.isAgentRunActive = true;
		this.abortRequested = false;
		let prepared = false;
		try {
			const messages = await this.prepareRun(input);
			this.flushPendingMessages();
			this.recordThinkingLevel(this.sessionManager.getBranch());
			prepared = true;
			if (this.abortRequested) return;
			await this.agent.prompt(messages);
			// SDK 等待 agent_end 的订阅者结算后才允许继续。
			while (await this.recovery.handlePostAgentRun()) {
				if (this.abortRequested) break;
				await this.agent.continue();
			}
		} finally {
			delete this.agent.prepareNextTurnWithContext;
			this.requestPrompt = undefined;
			if (this.abortRequested) this.recovery.finishCancelledRetry();
			try {
				this.flushPendingMessages();
			} finally {
				if (prepared) await this.emitAgentSettled();
				else {
					this.isAgentRunActive = false;
					this.resolveIdle();
				}
			}
		}
	}

	private async prepareRun(input: UserMessage): Promise<AgentMessage[]> {
		const lastAssistant = this.findLastAssistantMessage();
		if (lastAssistant) {
			await this.recovery.checkCompaction(lastAssistant, false);
		}

		await this.mcp.current?.prepare(this.inputLifetime.signal);
		const base = this.loadout.promptOptions(true);
		await this.config.workspace.prompt.prepare(base, { cwd: this.cwd, isProjectTrusted: () => this.settingsManager.isProjectTrusted() });

		const messages: AgentMessage[] = [input];
		const updateMessage = this.loadout.preparePatch(base);
		if (updateMessage) messages.unshift(updateMessage);

		this.agent.prepareNextTurnWithContext = async ({ context }) => {
			const next = await this.recovery.compactBeforeNextAssistantResponse(context);
			base.selectedTools = this.loadout.getActiveToolNames();
			this.loadout.prepareDiscovery(base, true);
			const patch = this.loadout.preparePatch(base, next.messages);
			const { tools, model, thinkingLevel } = this.agent.state;
			return { context: { ...next, tools: tools.slice() }, ...(patch && { messages: [patch] }), model, thinkingLevel };
		};
		return messages;
	}

	async prompt(text: string, options?: PromptOptions): Promise<void> {
		if (this.isEmittingAgentSettled) {
			this.deferredSettledActions.push(() => this.prompt(text, options));
			return;
		}
		const { signal } = this.inputLifetime;
		signal.throwIfAborted();
		if (options?.expandPromptTemplates !== false && text.startsWith("/") && await this.input.tryExecuteCommand(text)) return;
		if (this.recovery.blocksPrompt) {
			throw new Error(
				"Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry.",
			);
		}

		this.preparingInputs++;
		try {
			const prepared = await this.input.preparePrompt(text, options);
			signal.throwIfAborted();
			if (prepared === undefined) return;

			if (!this.isStreaming) {
				await this.input.validateModelAndAuth();
				signal.throwIfAborted();
			}
			const message: UserMessage = {
				role: "user", timestamp: Date.now(),
				content: [{ type: "text", text: prepared }, ...(options?.images ?? [])],
			};
			if (this.isStreaming) return this.input.queuePrompt(message, options?.streamingBehavior);
			this.title?.prepare(options?.source === "internal" ? undefined : prepared);
			return this.startRun(message);
		} finally {
			this.preparingInputs--;
			this.resolveIdle();
		}
	}

	appendSkillContext(result: SkillLoadResult): void {
		const message: CustomMessage = {
			role: "custom", customType: SKILL_CONTEXT_MESSAGE, ...result, display: true, timestamp: Date.now(),
		};
		if (this.isStreaming) this.pendingCustomMessages.push(message);
		else this.appendCustomMessage(message);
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
		for (const message of this.pendingCustomMessages.splice(0)) this.appendCustomMessage(message);
	}

	async abort(): Promise<void> {
		this.inputLifetime.abort();
		this.inputLifetime = new AbortController();
		if (this.isAgentRunActive) {
			this.abortRequested = true;
		}
		this.recovery.abortRetry();
		this.recovery.abortSummary();

		this.agent.abort();
		await this.waitForIdle();
	}

	async waitForIdle(): Promise<void> {
		if (!this.isIdle || this.isEmittingAgentSettled) await (this.idleWait ??= Promise.withResolvers<void>()).promise;
		await this.agent.waitForIdle();
		await this.loadout.nestedToolCalls.settle();
	}

	restoreThinking() {
		this.preferences.restore(this.sessionManager.getBranch(), this.model);
	}

	async setModel(model: Model<Api>): Promise<void> {
		if (!(await this.modelRuntime.checkAuth(model.provider))) {
			throw new Error(`No API key for ${model.provider}/${model.id}`);
		}

		const previousModel = this.model;
		this.agent.state.model = model;
		this.sessionManager.appendModelChange(model.provider, model.id);
		if (!modelsAreEqual(previousModel, model)) {
			this.setThinkingLevel(defaultThinkingLevel(model, this.modelRuntime, this.settingsManager));
			this.preferences.selectModel(model);
			this.bindings.presence?.onModelSelect(model);
		}
	}

	setThinkingLevel(level: ThinkingLevel): void {
		const model = this.model;
		const effective = model ? clampThinkingLevel(model, level) : level;
		if (effective === this.thinkingLevel) return;
		this.agent.state.thinkingLevel = effective;
		this.sessionManager.appendThinkingLevelChange(effective);
		this.emit({ type: "thinking_level_changed", level: effective });
		this.preferences.selectLevel(effective, model);
	}

	getAvailableThinkingLevels(): ThinkingLevel[] {
		const model = this.model;
		return model ? getSupportedThinkingLevels(model) : [...MODEL_THINKING_LEVELS];
	}

	setSteeringMode(mode: QueueMode): void {
		this.agent.steeringMode = mode;
		this.settingsManager.setSteeringMode(mode);
	}

	setFollowUpMode(mode: QueueMode): void {
		this.agent.followUpMode = mode;
		this.settingsManager.setFollowUpMode(mode);
	}

	private bindRuntime(activeToolNames: string[]): void {
		this.loadout.bindDiscovery();
		this.loadout.refreshRegistry(activeToolNames);
	}

	async reload(signal: AbortSignal): Promise<void> {
		if (this.isStreaming) {
			throw new Error("Wait for the current response to finish before reloading.");
		}
		if (this.recovery.isCompacting) {
			throw new Error("Wait for compaction to finish before reloading.");
		}

		await this.loadout.nestedToolCalls.settle();
		const previousTools = this.loadout.selectionForReload();
		this.title?.close();
		await this.mcp.close();
		await this.bindings.close("reload");
		const getDefaultTools = () => this.settingsManager.getDefaultTools() ?? DEFAULT_TOOL_NAMES;
		const previousDefaultTools = new Set(getDefaultTools());
		await this.settingsManager.reload();
		this.agent.steeringMode = this.settingsManager.getSteeringMode();
		this.agent.followUpMode = this.settingsManager.getFollowUpMode();
		const current = this.model;
		await this.config.modelConfig.reload();
		await this.config.reloadResources();

		const addedDefaultTools = getDefaultTools().filter((name) => !previousDefaultTools.has(name));

		this.tools = bindWorkspaceExecution(this, this.config);
		this.bindRuntime([...this.loadout.getActiveToolNames(), ...addedDefaultTools]);

		const result = await this.modelRuntime.refresh({ allowNetwork: false, signal });
		signal.throwIfAborted();
		if (result.errors.size) throw new AggregateError(result.errors.values(), "模型配置重载失败");
		const updated = current && this.modelRuntime.getModel(current.provider, current.id);
		if (updated) {
			this.agent.state.model = updated;
			this.setThinkingLevel(this.thinkingLevel);
		} else {
			const favorites = resolveModelScope(this.settingsManager.getEnabledModels() ?? [], this.modelRuntime.getAvailableSnapshot());
			const { model, warning } = selectSessionModel(this.sessionManager.getBranch(), this.settingsManager, this.modelRuntime, favorites.scopedModels[0]);
			if (model) await this.setModel(model);
			if (warning) this.bindings.notify(warning, "warning");
		}
		await this.start({ type: "session_start", reason: "reload" }, previousTools);
	}

	appendEntry(customType: string, data: unknown): void {
		this.emit({ type: "entry_appended", entry: this.sessionManager.appendCustomEntry(customType, data) });
	}

	setSessionName(name: string): void {
		this.title?.rename();
		this.sessionManager.appendSessionInfo(name);
		const event = { type: "session_info_changed", name: this.sessionManager.getSessionName() } as const;
		this.emit(event);
		this.bindings.presence?.onSessionName(event.name);
	}

	getLastAssistantText(): string | undefined {
		for (let i = this.messages.length - 1; i >= 0; i--) {
			const message = this.messages[i];
			if (message?.role !== "assistant") continue;
			const text = contentText(message.content, "").trim();
			if (text || message.stopReason === "stop") return text || undefined;
		}
	}
}
