import {
	type AfterToolCallContext, type AfterToolCallResult, type AgentMessage, type AgentState,
	type AgentToolCallOutcome, type BeforeToolCallContext, type BeforeToolCallResult, runToolCall,
} from "@earendil-works/pi-agent-core";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type { SystemMessage } from "@earendil-works/pi-ai/compat";
import type {
	SourceInfo, ExecuteToolOptions, ToolExposure, ToolInfo, ToolLoadout, NormalizedBuildSystemPromptOptions, SystemPromptModel,
} from "@earendil-works/pi-coding-agent";
import { NestedToolCallRunner } from "./nested-tool-calls.ts";
import { ScriptDirectory } from "../../tool-loadout/codemode.ts";
import { bindDiscoveryTools, type BoundTool, unavailablePowerShell } from "./tool-catalog.ts";
import { normalizeToolResultImages } from "../../media/tool-result-images.ts";
import { normalizeBuildSystemPromptOptions } from "../../system-prompt/options.ts";
import { systemPatch } from "../session-turn.ts";
import { preparedSections } from "../../system-prompt/sections.ts";
import type { WorkspaceSession } from "./workspace-session.ts";

type AgentTool = AgentState["tools"][number];
// 沿用旧会话的内置目录顺序，但只绑定当前工作区提供的执行器。
const builtinOrder = ["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"];

export class SessionTools {
	constructor(private session: WorkspaceSession) {}

	private directory = new ScriptDirectory();
	private discovery = new Map<string, BoundTool>();
	private mcp = new Map<string, BoundTool>();

	publishMcpTool(definition: BoundTool["definition"], sourceInfo: SourceInfo) {
		// MCP 工具只使用 core 的四个执行参数。
		const executor = { ...definition, execute: definition.execute as AgentTool["execute"] };
		this.mcp.set(definition.name, { definition, executor, sourceInfo });
		this.refreshRegistry();
	}

	bindDiscovery() {
		this.directory = new ScriptDirectory();
		this.mcp.clear();
		this.discovery = bindDiscoveryTools(this.session, this.directory);
	}

	prepareScriptDirectory(options: NormalizedBuildSystemPromptOptions, record: boolean) {
		const active = new Set(options.selectedTools);
		if (!this.discovery.has("codemode")) return;
		const section = this.directory.section(this.getAllTools(), active, this.session.settingsManager.getSettings().codemode?.inlineBudget, record);
		if (section) options.sections.codemode = section;
		if (record && active.has("codemode")) {
			this.applyToolLoadout(options.selectedTools);
			options.hiddenTools = [...this.hiddenDeclarations];
		}
	}

	pending = new Set<string>();
	restored = new Set<string>();
	private catalog = new Map<string, BoundTool>();
	nestedToolCalls: NestedToolCallRunner | undefined;
	private readonly runningNested = new Set<Promise<AgentToolCallOutcome>>();

	async settleNested() { await Promise.allSettled(this.runningNested); }
	private hiddenDeclarations: ReadonlySet<string> = new Set();
	private toolPromptSnippets: Map<string, string> = new Map();
	private toolPromptGuidelines: Map<string, string[]> = new Map();

	installAgentToolHooks(): void {
		this.session.agent.beforeToolCall = (context, signal) => this.beforeToolCall(context, undefined, signal);
		this.session.agent.afterToolCall = (context) => this.afterToolCall(context);
	}

	private async beforeToolCall(
		{ toolCall, args }: BeforeToolCallContext,
		parentToolCallId?: string, signal?: AbortSignal,
	): Promise<BeforeToolCallResult | undefined> {
		if (parentToolCallId === undefined && this.discovery.has("codemode") && this.getActiveToolNames().includes("codemode")) {
			const blocked = this.directory.blockDirect(toolCall.name);
			if (blocked) return blocked;
		}
		const blocked = await this.session.mcp.current?.beforeCall(toolCall.name, args as Record<string, unknown>, parentToolCallId, signal);
		if (blocked) return blocked;
		return this.session.tools.beforeCall({ type: "tool_call", toolName: toolCall.name, toolCallId: toolCall.id,
			...(parentToolCallId !== undefined && { parentToolCallId }), input: args as Record<string, unknown> }, signal);
	}

	private async afterToolCall(
		{ toolCall, args, result, isError }: AfterToolCallContext,
		parentToolCallId?: string,
	): Promise<AfterToolCallResult | undefined> {
		await this.session.tools.afterCall({ type: "tool_result", toolName: toolCall.name, toolCallId: toolCall.id,
			...(parentToolCallId !== undefined && { parentToolCallId }), input: args as Record<string, unknown>, content: result.content, details: result.details,
			isError, ...(result.structuredContent !== undefined && { structuredContent: result.structuredContent }), ...(result.usage && { usage: result.usage }) });
		const content = result.content;

		const resizeOptions = this.session.recovery.limitsModel()?.inputLimits?.images?.resize;
		const normalizedContent = await normalizeToolResultImages(content, {
			autoResizeImages: this.session.settingsManager.getImageAutoResize(),
			...(resizeOptions ? { resizeOptions } : {}),
		});

		return normalizedContent === content ? undefined : { content: normalizedContent };
	}

	async executeNestedToolCall(
		parentToolCallId: string,
		name: string,
		args: unknown,
		options: ExecuteToolOptions,
	): Promise<AgentToolCallOutcome> {
		this.nestedToolCalls ??= new NestedToolCallRunner({
			getTools: () => this.callable(),
			isSequential: () => this.session.agent.toolExecution === "sequential",
			runToolCall: (toolCall, parentId, signal, onUpdate) => {
				const assistantMessage = this.session.findLastAssistantMessage();
				if (!assistantMessage) {
					return Promise.resolve({
						toolCall,
						result: { content: [{ type: "text", text: "No assistant message issued this call" }], details: {} },
						isError: true,
					});
				}
				return runToolCall(toolCall, {
					tools: this.callable(),
					assistantMessage,
					context: { messages: this.session.agent.state.messages, tools: this.session.agent.state.tools },
					beforeToolCall: (context) => this.beforeToolCall(context, parentId, signal),
					afterToolCall: (context) => this.afterToolCall(context, parentId),
					...(signal && { signal }),
					onUpdate,
				});
			},
			emit: async (event) => {
				await this.session.bindings.forward(event);
				this.session.emit(event);
			},
		});
		const call = this.nestedToolCalls.execute(parentToolCallId, name, args, options);
		this.runningNested.add(call);
		try { return await call; } finally { this.runningNested.delete(call); }
	}

	promptModel(): SystemPromptModel {
		const { id, name, provider } = this.session.agent.state.model;
		return { id, name, provider };
	}

	isHidden(name: string): boolean { return this.hiddenDeclarations.has(name); }

	getActiveToolNames(): string[] {
		return this.session.agent.state.tools.map((t) => t.name);
	}

	getCallableToolNames(): string[] {
		return this.callable().map((t) => t.name);
	}

	getAllTools(): ToolInfo[] {
		const available: ToolInfo[] = Array.from(this.catalog.values()).map(({ definition, sourceInfo }) => ({
			name: definition.name,
			description: definition.description,
			parameters: definition.parameters,
			...(definition.outputSchema !== undefined && { outputSchema: definition.outputSchema }),
			...(definition.promptGuidelines !== undefined && { promptGuidelines: definition.promptGuidelines }),
			exposure: this.getToolExposure(definition.name),
			...(definition.namespace ? { namespace: definition.namespace } : {}),
			...(definition.annotations ? { annotations: { ...definition.annotations } } : {}),
			...(definition.reachesTools ? { reachesTools: definition.reachesTools } : {}),
			sourceInfo,
		}));
		if (!this.catalog.has("powershell")) available.splice(available.filter(t => t.name === "read" || t.name === "bash").length, 0, unavailablePowerShell);
		return available;
	}

	getToolDefinition(name: string): BoundTool["definition"] | undefined {
		return this.catalog.get(name)?.definition;
	}

	setActiveToolsByName(toolNames: string[]): void {
		const previous = this.getActiveToolNames();
		this.setActiveTools(toolNames);

		const active = new Set(this.getActiveToolNames());
		if (previous.some((name) => !active.has(name) && this.restored.has(name))) {
			this.pending.clear();
		}
	}

	private setActiveTools(toolNames: string[]): void {
		const tools = this.applyToolLoadout(toolNames);
		for (const tool of tools) this.pending.delete(tool.name);
	}

	private getToolExposure(name: string): ToolExposure {
		return this.catalog.get(name)?.definition.exposure ?? "direct";
	}

	callable(active: ReadonlySet<string> = new Set(this.getActiveToolNames())): AgentTool[] {
		return [...this.catalog.values()].map(t => t.executor).filter((tool) => {
			const exposure = this.getToolExposure(tool.name);
			return exposure === "codemode" || exposure === "deferred" || (exposure === "direct" && active.has(tool.name));
		});
	}

	private applyToolLoadout(toolNames: string[]): AgentTool[] {
		const requested = new Set(toolNames);
		const kept = this.getActiveToolNames().filter((name) => requested.has(name));
		const tools = [...new Set([...kept, ...requested])].flatMap((name) => {
			const tool = this.catalog.get(name)?.executor;
			return tool && this.getToolExposure(name) !== "hidden" ? [tool] : [];
		});
		const hooks = tools.flatMap((tool) => {
			const entry = this.catalog.get(tool.name);
			return entry?.definition.prepareLoadout ? [entry] : [];
		});
		const hidden = new Set<string>();
		let declared = tools;
		if (hooks.length > 0) {
			const loadout: ToolLoadout = {
				declared: tools,
				callable: this.callable(new Set(tools.map((tool) => tool.name))),
				registered: [...this.catalog.values()].map(t => t.executor),
				getExposure: (name) => this.getToolExposure(name),
				getNamespace: (name) => this.catalog.get(name)?.definition.namespace,
				getPromptGuidelines: (name) => this.toolPromptGuidelines.get(name) ?? [],
			};
			const descriptions = new Map<string, string>();
			for (const { definition, sourceInfo } of hooks) {
				try {
					const changes = definition.prepareLoadout?.(loadout);
					for (const [name, description] of Object.entries(changes?.descriptions ?? {})) {
						descriptions.set(name, description);
					}
					for (const name of changes?.hiddenDeclarations ?? []) hidden.add(name);
				} catch (error) {
					this.session.bindings.notify(`${sourceInfo.path}: ${error}`, "error");
				}
			}
			declared = tools.map((tool) => {
				const description = descriptions.get(tool.name);
				return description === undefined ? tool : { ...tool, description };
			});
		}
		this.hiddenDeclarations = hidden;
		this.session.agent.state.tools = declared;
		return declared;
	}

	private normalizePromptSnippet(text: string | undefined): string | undefined {
		if (!text) return undefined;
		const oneLine = text
			.replace(/[\r\n]+/g, " ")
			.replace(/\s+/g, " ")
			.trim();
		return oneLine.length > 0 ? oneLine : undefined;
	}

	private normalizePromptGuidelines(guidelines: string[] | undefined): string[] {
		if (!guidelines || guidelines.length === 0) {
			return [];
		}

		const unique = new Set<string>();
		for (const guideline of guidelines) {
			const normalized = guideline.trim();
			if (normalized.length > 0) {
				unique.add(normalized);
			}
		}
		return Array.from(unique);
	}

	get promptOptions(): NormalizedBuildSystemPromptOptions {
		const toolSnippets: Record<string, string> = {};
		for (const name of this.catalog.keys()) {
			const snippet = this.toolPromptSnippets.get(name);

			if (snippet) toolSnippets[name] = snippet;
		}

		return normalizeBuildSystemPromptOptions({
			cwd: this.session.cwd,
			skills: [...this.session.resources.skills.values()],
			selectedTools: this.getActiveToolNames(),
			hiddenTools: [...this.hiddenDeclarations],
			model: this.promptModel(),
			toolSnippets,
			toolGuidelines: Object.fromEntries(this.toolPromptGuidelines),
		});
	}

	preparePatch(
		options: NormalizedBuildSystemPromptOptions,
		messages: AgentMessage[] = this.session.agent.state.messages,
	): SystemMessage | undefined {
		options.selectedTools = this.applyToolLoadout(options.selectedTools).map((tool) => tool.name);

		options.hiddenTools = [...this.hiddenDeclarations];

		options.model = this.promptModel();
		return systemPatch(messages, preparedSections(options));
	}

	installHiddenDeclarationsProjection(): void {
		const previousTransformContext = this.session.agent.transformContext;
		this.session.agent.transformContext = async (messages, signal) => {
			const transformed = previousTransformContext ? await previousTransformContext(messages, signal) : messages;
			const hidden = this.hiddenDeclarations;
			if (hidden.size === 0) return transformed;
			return transformed.map((message) => {
				if (message.role !== "system" || (!message.toolsAdded && !message.toolsRemoved)) return message;
				const { toolsAdded, toolsRemoved, ...rest } = message;
				const added = toolsAdded?.filter((tool) => !hidden.has(tool.name)) ?? [];
				const removed = toolsRemoved?.filter((tool) => !hidden.has(tool.name)) ?? [];
				return {
					...rest,
					...(added.length > 0 ? { toolsAdded: added } : {}),
					...(removed.length > 0 ? { toolsRemoved: removed } : {}),
				};
			});
		};
	}

	restoreToolsFromTranscript(): void {
		this.pending.clear();
		this.restored.clear();

		const systemMessages = this.session.sessionManager
			.getBranch()
			.flatMap((entry) => (entry.type === "message" && entry.message.role === "system" ? [entry.message] : []));

		if (systemMessages.length === 0) return;

		const mentioned = new Set(
			systemMessages
				.flatMap((message) => [...(message.toolsAdded ?? []), ...(message.toolsRemoved ?? [])])
				.map((tool) => tool.name),
		);

		const newTools = [...this.catalog.keys()].filter(
			(name) =>
				!mentioned.has(name) && !builtinOrder.includes(name) && this.isActivatedOnRegistration(name),
		);

		const recorded = getCurrentTools(systemMessages).map(tool => tool.name);
		const names = [...recorded, ...newTools];
		this.pending = new Set(names);
		this.restored = new Set(recorded);
		this.setActiveTools(names);
	}

	refreshRegistry(options?: { activeToolNames?: string[]; includeDefaultTools?: boolean }): void {
		const previousActivatedOnRegistration = new Set(
			[...this.catalog.keys()].filter((name) => this.isActivatedOnRegistration(name)),
		);
		const previousActiveToolNames = this.getActiveToolNames();

		const definitions = new Map([...this.discovery, ...this.session.tools.catalog, ...this.mcp]);
		const order = [...new Set([...builtinOrder, ...definitions.keys()])];
		this.catalog = new Map(order.flatMap(name => {
			const item = definitions.get(name);
			return item ? [[name, item] as const] : [];
		}));
		this.toolPromptSnippets = new Map(
			Array.from(this.catalog.values())
				.map(({ definition }) => {
					const snippet = this.normalizePromptSnippet(definition.promptSnippet);
					return snippet ? ([definition.name, snippet] as const) : undefined;
				})
				.filter((entry): entry is readonly [string, string] => entry !== undefined),
		);
		this.toolPromptGuidelines = new Map(
			Array.from(this.catalog.values())
				.map(({ definition }) => {
					const guidelines = this.normalizePromptGuidelines(definition.promptGuidelines);
					return guidelines.length > 0 ? ([definition.name, guidelines] as const) : undefined;
				})
				.filter((entry): entry is readonly [string, string[]] => entry !== undefined),
		);

		const nextActiveToolNames = (
			options?.activeToolNames ? [...options.activeToolNames] : [...previousActiveToolNames]
		);

		if (options?.includeDefaultTools) {
			nextActiveToolNames.push("read");
			for (const name of definitions.keys()) {
				if (this.isActivatedOnRegistration(name)) nextActiveToolNames.push(name);
			}
		} else if (!options?.activeToolNames) {
			for (const toolName of this.catalog.keys()) {
				if (!previousActivatedOnRegistration.has(toolName) && this.isActivatedOnRegistration(toolName)) {
					nextActiveToolNames.push(toolName);
				}
			}
		}

		nextActiveToolNames.push(...this.pending);

		this.setActiveTools([...new Set(nextActiveToolNames)]);
	}

	private isDeclarable(name: string): boolean {
		const exposure = this.getToolExposure(name);
		return exposure === "direct" || exposure === "model-only";
	}

	private isActivatedOnRegistration(name: string): boolean {
		return this.isDeclarable(name) && this.catalog.get(name)?.definition.defaultActive !== false;
	}
}
