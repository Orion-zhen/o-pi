import assert from "node:assert/strict";
import { AssistantPerformanceTracker } from "../observability/message-performance/tracker.ts";
import { WorkspaceMcpRuntime } from "./tools/mcp.ts";
import { ThinkingLevelPreferences } from "../models/selection/thinking-preferences.ts";
import { SessionTitle } from "./auto-title/session.ts";
import { generateTitle } from "./auto-title/generate.ts";
import type { Agent, AgentEvent, AgentMessage, AgentState, ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
	type Api, type AssistantMessage, type Model, type SystemMessage, type ToolResultMessage, type UserMessage, clampThinkingLevel, cleanupSessionResources,
	contentText, getCurrentSystemPrompt, getCurrentTools, getToolStateChanges, modelsAreEqual,
} from "@earendil-works/pi-ai";
import { SKILL_CONTEXT_MESSAGE, type SkillLoadResult } from "../context/skills/types.ts";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import type { SessionManager } from "./history/manager.ts";
import type { CustomMessage } from "./history/messages.ts";
import type { ContextEdit, SessionEntry } from "./history/types.ts";
import { systemPromptUpdates } from "../context/system-prompt/sections.ts";
import { prepareSystemPrompt, readCurrentSystemPrompt } from "../context/system-prompt/current.ts";
import { SessionPause, readCheckpoint, type ResumePlan } from "./turn/pause.ts";
import { SessionShell } from "./turn/bash.ts";
import { SessionBindings } from "./observers.ts";
import { resolveModelScope } from "../models/selection/scope.ts";
import { defaultThinkingLevel, selectSessionModel } from "../models/selection/session.ts";
import type { WorkspaceSettings } from "./settings/workspace.ts";
import { selectSkills } from "../context/skills/loader.ts";
import { SessionInput, type ResolvedPrompt } from "./turn/input.ts";
import { bindWorkspaceExecution } from "./tools/execution.ts";
import { SessionSelection } from "./tools/selection.ts";
import { SessionTools } from "./tools/loadout.ts";
import { ModelToolCalls } from "./tools/model-calls.ts";
import { SessionRecovery } from "./recovery.ts";
import type { AgentSessionEvent, AgentSessionEventListener } from "./events.ts";
import type { PromptOptions, SessionConfig } from "./options.ts";

export class WorkspaceSession {
	tools: ReturnType<typeof bindWorkspaceExecution>;
	readonly loadout: SessionTools;
	readonly selection: SessionSelection;
	readonly recovery = new SessionRecovery(this);
	readonly suspension = new SessionPause(this);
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
	readonly thinkingPreferences = new ThinkingLevelPreferences(this);
	readonly resources: SessionConfig["resources"];
	readonly cwd: string;
	readonly modelRuntime: SessionConfig["modelRuntime"];
	private readonly performance = new AssistantPerformanceTracker();
	private requestPrompt: string | undefined;
	private modelCalls: ModelToolCalls | undefined;

	constructor(private readonly config: SessionConfig) {
		const { host, workspace, cacheWarmer } = config;
		this.input = new SessionInput(this);
		this.agent = config.agent;
		this.loadout = new SessionTools(this);
		this.sessionManager = config.sessionManager;
		this.settingsManager = config.settingsManager;
		this.resources = config.resources;
		this.cwd = this.sessionManager.getCwd();
		this.modelRuntime = config.modelRuntime;
		this.mcp = new WorkspaceMcpRuntime(this, workspace.mcp, config.mcp);
		cacheWarmer.onStatusChanged = () => this.emit({ type: "cache_warming_changed" });
		cacheWarmer.onWarmed = (entry) => this.emit({ type: "entry_appended", entry });

		this.bindings = new SessionBindings(this, config);
		if (host.kind === "interactive") this.title = new SessionTitle({
			name: () => this.sessionName, rename: name => this.setSessionName(name),
			hasUserHistory: () => this.sessionManager.getEntries().some(entry => entry.type === "message" && entry.message.role === "user"),
			branchMessages: () => this.sessionManager.getBranch().flatMap(entry => entry.type === "message" ? [entry.message] : []),
			generate: (options, messages, signal) => generateTitle(options, messages, this.tools.context(), signal, message => {
				const entry = this.sessionManager.appendUsage("auto_title", message.provider, message.responseModel ?? message.model, message.usage);
				this.emit({ type: "entry_appended", entry });
			}),
			warn: message => this.bindings.notify(message, "warning"),
		}, host.title, config.signal);
		this.tools = bindWorkspaceExecution(this, this.config);
		this.selection = new SessionSelection(this, workspace, host.ui);

		this.unsubscribeAgent = this.agent.subscribe(this.handleAgentEvent);
		this.installAgentHooks();
		this.bindRuntime(config.initialActiveToolNames);
	}

	async start(event = this.config.sessionStartEvent, previousTools?: string[]) {
		await this.bindings.start(event);
		if (this.config.host.kind === "interactive") await this.selection.initialize(previousTools);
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

	get interrupted() { return this.abortRequested || this.suspension.requested; }
	get activeBatch() {
		assert(this.modelCalls);
		return this.modelCalls;
	}

	private installAgentHooks() {
		this.agent.finishTurn = () => this.interrupted ? { action: "end" } : undefined;
		this.agent.prepareRequest = ({ context }) => {
			const { tools, model, thinkingLevel } = this.agent.state;
			const { messages } = this.sessionManager.buildSessionProjection();
			this.modelCalls = new ModelToolCalls(this, { tools, messages });
			return { context: { ...context, messages, tools: this.modelCalls.delegates() }, model, thinkingLevel };
		};
		this.agent.transformContext = async messages => {
			const visible = this.loadout.filterHiddenDeclarations(messages);
			this.requestPrompt = getCurrentSystemPrompt(visible);
			return visible;
		};
	}

	emit(event: AgentSessionEvent): void {
		for (const listener of this.eventListeners) listener(event);
	}

	resolveIdle(): void {
		if (!this.isIdle) return;
		this.idleWait?.resolve();
		this.idleWait = undefined;
	}

	private finishRun(prepared: boolean): void {
		this.isAgentRunActive = false;
		try {
			const checkpoint = this.modelCalls?.checkpoint;
			this.modelCalls = undefined;
			this.suspension.finish(checkpoint);
			if (!prepared) return;
			this.config.cacheWarmer.onAgentSettled();
			const aborted = this.abortRequested || this.canResume;
			this.bindings.settled(aborted);
			this.emit({ type: "agent_settled", aborted });
		} finally {
			this.resolveIdle();
		}
	}

	async publish(event: AgentEvent) {
		await this.bindings.forward(event);
		this.emit(event);
	}

	private async endToolMessage(message: ToolResultMessage) {
		await this.publish({ type: "message_end", message });
		const entry = this.sessionManager.appendMessage(message);
		this.modelCalls?.recordResult(message.toolCallId, entry.id);
		return entry.id;
	}

	private handleAgentEvent = async (event: AgentEvent, signal: AbortSignal): Promise<void> => {
		switch (event.type) {
			case "agent_start":
				if (this.abortRequested) this.agent.abort();
				break;
			case "turn_start":
				await this.mcp.current?.turnStart();
				break;
			case "tool_execution_start":
				if (this.modelCalls) return;
				break;
			case "tool_execution_end":
				if (this.modelCalls) return this.modelCalls.end(event);
				break;
			case "message_start": {
				const { message } = event;
				if (message.role === "user") {
					this.recovery.overflowRecoveryAttempted = false;
					const prompt = message.content;
					await this.input.deliver(message);
					this.title?.userMessage(contentText(prompt, ""), message.timestamp);
				} else if (message.role === "toolResult") {
					await this.modelCalls?.commit(message);
					this.loadout.nestedToolCalls.attachTo(message);
				}
				break;
			}
			case "message_update":
				if (event.message.role === "assistant") this.performance.updateMessage(event.message, event.assistantMessageEvent);
				break;
			case "message_end":
				if (event.message.role === "toolResult") {
					await this.endToolMessage(event.message);
					return;
				}
				if (event.message.role === "assistant") this.performance.endMessage(event.message);
				break;
			case "agent_end":
				this.loadout.nestedToolCalls.clear();
				break;
		}
		await this.publish(event);

		if (event.type === "message_end") {
			const { message } = event;
			if (message.role === "user" || message.role === "system" || message.role === "assistant") {
				const entry = this.sessionManager.appendMessage(message);
				if (message.role === "assistant") {
					if (!this.modelCalls?.prepare(message, entry.id, signal)) this.modelCalls = undefined;
					this.recovery.acceptAssistant(message, entry.id);
				}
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

	applyPreferences(): void {
		const { steering_mode, follow_up_mode } = this.settingsManager.session.value;
		this.agent.steeringMode = steering_mode;
		this.agent.followUpMode = follow_up_mode;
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

	private promptContext(record: boolean) {
		return {
			cwd: this.cwd,
			isProjectTrusted: () => this.settingsManager.isProjectTrusted(),
			promptOptions: () => this.loadout.promptOptions(record),
		};
	}

	readSystemPrompt() {
		return readCurrentSystemPrompt({
			...this.promptContext(false),
			live: this.requestPrompt,
			sessionManager: this.sessionManager,
		}, this.config.workspace.prompt);
	}

	get messages(): AgentMessage[] {
		return this.agent.state.messages;
	}

	editContext(edits: ContextEdit[]) {
		const entries = this.sessionManager.appendContextEdits(edits);
		const projection = this.refreshContext();
		for (const entry of entries) this.emit({ type: "entry_appended", entry });
		return projection;
	}

	refreshContext() {
		const projection = this.sessionManager.buildSessionProjection();
		this.agent.state.messages = projection.messages;
		return projection;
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

	private flushPendingMessages() {
		this.bash.flushPendingBashMessages();
		this.flushPendingCustomMessages();
	}

	private get checkpoint() { return this.isIdle ? readCheckpoint(this.sessionManager) : undefined; }
	get checkpointId() { return this.checkpoint?.id; }
	get canResume() { return this.checkpointId !== undefined; }

	async resume(expectedId?: string) {
		const plan = this.checkpoint;
		if (expectedId !== undefined && plan?.id !== expectedId) {
			throw new Error(`Subagent checkpoint mismatch: expected ${expectedId}, found ${plan?.id ?? "none"}`);
		}
		if (!plan) throw new Error("当前会话没有可继续的任务。");
		await this.startRun(plan);
	}

	private async resumeTools(plan: Extract<ResumePlan, { kind: "tools" }>) {
		const { signal } = this.inputLifetime;
		const batch = new ModelToolCalls(this, this.agent.state, plan.runs);
		batch.schedule(plan.pending, plan.message, plan.assistantId, signal);
		this.modelCalls = batch;
		this.sessionManager.branch(plan.parentId);
		this.refreshContext();
		try {
			await this.sessionManager.replayToolResults(plan.tail, plan.replacements, async id => {
				const message = await batch.message(id);
				await this.handleAgentEvent({ type: "message_start", message }, signal);
				return this.endToolMessage(message);
			});
		} finally {
			this.loadout.nestedToolCalls.clear();
			this.refreshContext();
		}
	}

	private async pausePrompt(message: UserMessage, [update]: SystemMessage[]) {
		// SDK 尚未接手本轮。先按正常顺序保存系统指令、工具声明和用户消息。
		const { toolsAdded, toolsRemoved } = getToolStateChanges(getCurrentTools(this.messages), this.state.tools);
		if (update || toolsAdded.length || toolsRemoved.length) {
			this.sessionManager.appendMessage({ role: "system", content: "", timestamp: Date.now(), ...update,
				...(toolsAdded.length && { toolsAdded }), ...(toolsRemoved.length && { toolsRemoved }) });
		}
		const { signal } = this.inputLifetime;
		await this.handleAgentEvent({ type: "message_start", message }, signal);
		await this.handleAgentEvent({ type: "message_end", message }, signal);
		this.refreshContext();
	}

	private async startRun(input: { kind: "prompt"; message: UserMessage } | ResumePlan): Promise<void> {
		this.isAgentRunActive = true;
		this.abortRequested = false;
		let prepared = false;
		try {
			if (input.kind === "prompt") await this.recovery.checkCompaction();
			else await this.input.validateModelAndAuth();
			const { updates, prepareNextTurn } = await this.prepareRun();
			this.flushPendingMessages();
			prepared = true;
			if (this.interrupted) {
				if (input.kind === "prompt" && this.suspension.requested) await this.pausePrompt(input.message, updates);
				return;
			}
			this.agent.prepareNextTurn = prepareNextTurn;
			let messages: AgentMessage[];
			if (input.kind === "prompt") messages = [...updates, input.message];
			else {
				if (input.kind === "tools") await this.resumeTools(input);
				if (this.interrupted) return;
				messages = (await prepareNextTurn()).messages;
				if (this.interrupted) return;
			}
			this.recordThinkingLevel(this.sessionManager.getBranch());
			await this.agent.prompt(messages);
			// SDK 等待 agent_end 的订阅者结算后才允许继续。
			while (await this.recovery.handlePostAgentRun()) {
				if (this.interrupted) break;
				await this.agent.continue();
			}
		} finally {
			this.recovery.finishRetry();
			delete this.agent.prepareNextTurn;
			this.requestPrompt = undefined;
			try {
				this.flushPendingMessages();
			} finally {
				this.finishRun(prepared);
			}
		}
	}

	private async prepareRun() {
		await this.mcp.current?.prepare(this.inputLifetime.signal);
		const { base, updates } = await prepareSystemPrompt(this.promptContext(true), this.config.workspace.prompt, this.messages);

		const prepareNextTurn = async () => {
			const messages = await this.recovery.messagesForNextTurn();
			this.loadout.prepareDiscovery(base.sections, true);
			const { tools, model, thinkingLevel } = this.agent.state;
			return { context: { messages, tools: tools.slice() }, messages: systemPromptUpdates(messages, base), model, thinkingLevel };
		};
		return { updates, prepareNextTurn };
	}

	async prompt(input: ResolvedPrompt, options?: PromptOptions): Promise<void> {
		const { signal } = this.inputLifetime;
		const pause = this.suspension.signal;
		signal.throwIfAborted();
		pause.throwIfAborted();
		if (this.recovery.blocksPrompt) {
			throw new Error(
				"Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry.",
			);
		}

		this.preparingInputs++;
		try {
			const prepared = await this.input.preparePrompt(input);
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
			pause.throwIfAborted();
			if (this.isStreaming) return this.input.queuePrompt(message, options?.streamingBehavior);
			return this.startRun({ kind: "prompt", message });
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
		this.refreshContext();
		this.emit({ type: "message_start", message: appMessage });
		this.emit({ type: "message_end", message: appMessage });
	}

	private flushPendingCustomMessages(): void {
		for (const message of this.pendingCustomMessages.splice(0)) this.appendCustomMessage(message);
	}

	pause() {
		if (!this.isStreaming || this.abortRequested) return;
		this.suspension.request();
		this.recovery.abortRetry();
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
		if (!this.isIdle) await (this.idleWait ??= Promise.withResolvers<void>()).promise;
		await this.agent.waitForIdle();
		await this.loadout.nestedToolCalls.settle();
	}

	async setModel(model: Model<Api>): Promise<void> {
		if (!(await this.modelRuntime.checkAuth(model.provider))) {
			throw new Error(`No API key for ${model.provider}/${model.id}`);
		}

		const previousModel = this.model;
		this.agent.state.model = model;
		this.sessionManager.appendModelChange(model.provider, model.id);
		if (!modelsAreEqual(previousModel, model)) {
			this.setThinkingLevel(defaultThinkingLevel(model, this.modelRuntime, this.settingsManager.model.value));
			this.thinkingPreferences.selectModel();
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
		this.thinkingPreferences.selectLevel();
	}

	private bindRuntime(activeToolNames: string[]): void {
		this.loadout.bindDiscovery();
		this.loadout.refreshRegistry(activeToolNames);
	}

	async reload(signal: AbortSignal, trusted: boolean): Promise<void> {
		if (this.isStreaming) {
			throw new Error("Wait for the current response to finish before reloading.");
		}
		if (this.recovery.isCompacting) {
			throw new Error("Wait for compaction to finish before reloading.");
		}

		await this.loadout.nestedToolCalls.settle();
		const previousTools = this.loadout.selectionForReload();
		this.settingsManager.reload(trusted);
		this.title?.close();
		await this.mcp.close();
		await this.bindings.close("reload");
		this.applyPreferences();
		const current = this.model;
		await this.modelRuntime.reload();
		this.config.loadResources();

		this.tools = bindWorkspaceExecution(this, this.config);
		this.bindRuntime(previousTools);

		const result = await this.modelRuntime.refresh({ allowNetwork: false, signal });
		signal.throwIfAborted();
		if (result.errors.size) throw new AggregateError(result.errors.values(), "模型配置重载失败");
		const updated = current && this.modelRuntime.getModel(current.provider, current.id);
		if (updated) {
			this.agent.state.model = updated;
			this.setThinkingLevel(this.thinkingLevel);
		} else {
			const favorites = resolveModelScope(this.settingsManager.model.value.enabled_models, this.modelRuntime.getAvailableSnapshot());
			const { model, warning } = selectSessionModel(this.sessionManager.buildSessionProjection(), this.settingsManager.model.value, this.modelRuntime, favorites.scopedModels[0]);
			if (model) await this.setModel(model);
			if (warning && this.settingsManager.notices.models) this.bindings.notify(warning, "warning");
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
