import {
	type AfterToolCallContext, type AfterToolCallResult, type AgentMessage, type AgentState,
	type BeforeToolCallContext, type BeforeToolCallResult, runToolCall,
} from "@earendil-works/pi-agent-core";
import { isMcpToolName } from "../../tools/mcp/workspace.ts";
import type { SystemMessage } from "@earendil-works/pi-ai/compat";
import type { ToolInfo, ToolExposure } from "../../tools/discovery/directory.ts";
import { NestedToolCallRunner } from "../../tools/nested-calls.ts";
import { nestedMutation, NESTED_MUTATION_ENTRY } from "../history/nested-mutation.ts";
import { ScriptDirectory } from "../../tools/discovery/codemode.ts";
import { unavailablePowerShell } from "../../tools/shell/register.ts";
import { bindDiscoveryTools, type BoundTool } from "./catalog.ts";
import { normalizeToolResultImages } from "../../tools/result-images.ts";
import type { SystemPromptOptions, SystemPromptModel } from "../../context/system-prompt/options.ts";
import { preparedSections, systemPatch } from "../../context/system-prompt/sections.ts";
import type { WorkspaceSession } from "../workspace-session.ts";
import type { McpDefinition } from "../../tools/mcp/catalog/definition.ts";
import { canDeclareTool, needsToolSearch } from "../../tools/discovery/search.ts";

type AgentTool = AgentState["tools"][number];
// 沿用旧会话的内置目录顺序，但只绑定当前工作区提供的执行器。
const builtinOrder = ["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"];

export class SessionTools {
	constructor(private session: WorkspaceSession) {}

	private directory = new ScriptDirectory();
	private discovery = new Map<string, BoundTool>();
	private mcp = new Map<string, BoundTool>();

	stageMcpTool(definition: McpDefinition) {
		this.mcp.set(definition.name, { definition, executor: definition });
	}

	bindDiscovery() {
		this.directory = new ScriptDirectory();
		this.mcp.clear();
		this.discovery = bindDiscoveryTools(this.session);
	}

	prepareDiscovery(options: SystemPromptOptions, record: boolean) {
		const mcp = this.session.mcp.current?.section();
		if (mcp) options.sections.mcp_servers = mcp;
		else delete options.sections.mcp_servers;
		delete options.sections.codemode;
		const active = new Set(options.selectedTools);
		if (!this.discovery.has("codemode")) return;
		const section = this.directory.section(this.getAllTools(), active, this.session.settingsManager.getSettings().codemode?.inlineBudget, record);
		if (section) options.sections.codemode = section;
		if (record && active.has("codemode")) {
			this.applyToolLoadout(options.selectedTools);
			options.hiddenTools = [...this.hiddenDeclarations];
		}
	}

	private pendingMcp = new Set<string>();
	private restored = new Set<string>();

	rememberMissingMcp(names: readonly string[]) {
		this.restored = new Set(names);
		this.pendingMcp = new Set(names.filter(name => isMcpToolName(name) && !this.mcp.has(name)));
	}

	selectionForReload() { return [...this.getActiveToolNames(), ...this.pendingMcp]; }
	private catalog = new Map<string, BoundTool>();
	private hiddenDeclarations: ReadonlySet<string> = new Set();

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
		await this.session.mcp.current?.beforeCall(toolCall.name, args as Record<string, unknown>, signal);
		const mcp = this.mcp.get(toolCall.name);
		if (mcp && parentToolCallId === undefined && !canDeclareTool(mcp.definition)) return { block: true, reason: "Call this tool from codemode." };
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

		const resizeOptions = this.session.model?.inputLimits?.images?.resize;
		const normalizedContent = await normalizeToolResultImages(content, {
			autoResizeImages: this.session.settingsManager.getImageAutoResize(),
			...(resizeOptions ? { resizeOptions } : {}),
		});

		return normalizedContent === content ? undefined : { content: normalizedContent };
	}

	readonly nestedToolCalls = new NestedToolCallRunner({
		isSequential: name => this.session.agent.toolExecution === "sequential" || this.catalog.get(name)?.executor.executionMode === "sequential",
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
				signal, onUpdate,
			});
		},
		emit: async (event) => {
			await this.session.bindings.forward(event);
			if (event.type === "tool_execution_end" && !event.isError) {
				const mutation = nestedMutation(event.toolCallId, event.toolName, event.result);
				if (mutation) this.session.appendEntry(NESTED_MUTATION_ENTRY, mutation);
			}
			this.session.emit(event);
		},
	});

	private promptModel(): SystemPromptModel {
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
		const available: ToolInfo[] = Array.from(this.catalog.values(), ({ definition }) => ({
			name: definition.name,
			description: definition.description,
			parameters: definition.parameters,
			...(definition.outputSchema !== undefined && { outputSchema: definition.outputSchema }),
			...(definition.promptGuidelines !== undefined && { promptGuidelines: definition.promptGuidelines }),
			exposure: this.getToolExposure(definition.name),
			...(definition.namespace ? { namespace: definition.namespace } : {}),
			...(definition.annotations ? { annotations: { ...definition.annotations } } : {}),
			...(definition.reachesTools ? { reachesTools: definition.reachesTools } : {}),
		}));
		if (!this.catalog.has("powershell")) available.splice(available.filter(t => t.name === "read" || t.name === "bash").length, 0, unavailablePowerShell);
		return available;
	}

	getToolDefinition(name: string): BoundTool["definition"] | undefined {
		return this.catalog.get(name)?.definition;
	}

	setActiveToolsByName(toolNames: string[]): void {
		// 追加工具保留待恢复项，替换原集合则放弃尚未到达的工具。
		if (this.pendingMcp.size && this.getActiveToolNames().some(name => this.restored.has(name) && !toolNames.includes(name))) {
			this.pendingMcp.clear();
		}
		this.applyToolLoadout(toolNames);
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

	private applyToolLoadout(toolNames: string[]): void {
		const requested = new Set(toolNames);
		const kept = this.getActiveToolNames().filter((name) => requested.has(name));
		const tools = [...new Set([...kept, ...requested])].flatMap((name) => {
			const tool = this.catalog.get(name)?.executor;
			return tool && this.getToolExposure(name) !== "hidden" ? [tool] : [];
		});
		const active = new Set(tools.map(tool => tool.name));
		const hidden = new Set(tools.filter(tool => !canDeclareTool({ parameters: tool.parameters, exposure: this.getToolExposure(tool.name) })).map(t => t.name));
		if (active.has("codemode")) {
			for (const name of this.directory.prepare(active, name => this.getToolExposure(name))) hidden.add(name);
		}
		if (active.has("tool_search") && !needsToolSearch(this.getAllTools(), active, !!this.session.mcp.tools?.pending.size)) hidden.add("tool_search");
		this.hiddenDeclarations = hidden;
		this.session.agent.state.tools = tools;
	}

	promptOptions(record: boolean): SystemPromptOptions {
		const toolGuidelines: Record<string, string[]> = {};
		for (const [name, { definition }] of this.catalog) {
			if (definition.promptGuidelines) toolGuidelines[name] = definition.promptGuidelines;
		}
		const options: SystemPromptOptions = {
			cwd: this.session.cwd,
			skills: [...this.session.resources.skills.values()],
			selectedTools: this.getActiveToolNames(),
			hiddenTools: [...this.hiddenDeclarations],
			model: this.promptModel(),
			toolGuidelines,
			appendSystemPrompt: "",
			sections: {},
			contextFiles: [],
		};
		this.prepareDiscovery(options, record);
		return options;
	}

	preparePatch(
		options: SystemPromptOptions,
		messages: AgentMessage[] = this.session.agent.state.messages,
	): SystemMessage | undefined {
		options.model = this.promptModel();
		return systemPatch(messages, preparedSections(options));
	}

	filterHiddenDeclarations(messages: AgentMessage[]): AgentMessage[] {
		const hidden = this.hiddenDeclarations;
		if (hidden.size === 0) return messages;
		return messages.map((message) => {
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
	}

	refreshRegistry(initial?: string[]): void {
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

		// 子任务的直接工具由委派时的快照决定，迟到的 MCP 服务也不能扩大选择。
		const { assignedTools } = this.session.tools;
		if (assignedTools) {
			this.applyToolLoadout([...assignedTools, ...previousActiveToolNames]);
			return;
		}
		const next = initial ? [...initial, "read"] : previousActiveToolNames;
		for (const name of definitions.keys()) {
			if ((initial || !previousActivatedOnRegistration.has(name)) && this.isActivatedOnRegistration(name)) next.push(name);
		}
		for (const name of this.pendingMcp) {
			if (this.mcp.has(name)) {
				next.push(name);
				this.pendingMcp.delete(name);
			}
		}
		this.applyToolLoadout(next);
	}

	private isActivatedOnRegistration(name: string): boolean {
		const exposure = this.getToolExposure(name);
		return (exposure === "direct" || exposure === "model-only") && this.catalog.get(name)?.definition.defaultActive !== false;
	}
}
