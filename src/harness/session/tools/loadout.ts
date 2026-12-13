import assert from "node:assert/strict";
import {
	type AfterToolCallContext, type AfterToolCallResult, type AgentMessage,
	type BeforeToolCallContext, type BeforeToolCallResult, runToolCall,
} from "@earendil-works/pi-agent-core";
import { isMcpToolName } from "../../tools/mcp/workspace.ts";
import type { ToolInfo } from "../../tools/discovery/directory.ts";
import { NestedToolCallRunner } from "../../tools/nested-calls.ts";
import { nestedMutation, NESTED_MUTATION_ENTRY } from "../history/nested-mutation.ts";
import { scriptSection } from "../../tools/discovery/codemode.ts";
import { unavailablePowerShell } from "../../tools/shell/register.ts";
import { bindDiscoveryTools, type BoundTool } from "./catalog.ts";
import { normalizeToolResultImages } from "../../tools/result-images.ts";
import type { SystemPromptOptions } from "../../context/system-prompt/options.ts";
import type { WorkspaceSession } from "../workspace-session.ts";
import type { McpDefinition } from "../../tools/mcp/catalog/definition.ts";
import { canDeclareTool, isIndirectExposure, isSearchableTool } from "../../tools/discovery/search.ts";

// 沿用旧会话的内置目录顺序，但只绑定当前工作区提供的执行器。
const builtinOrder = ["read", "bash", "powershell", "edit", "write", "grep", "find"];

export class SessionTools {
	constructor(private session: WorkspaceSession) {}

	private listedDirect: Set<string> | undefined;
	private discovery = new Map<string, BoundTool>();
	private mcp = new Map<string, BoundTool>();

	stageMcpTool(definition: McpDefinition) {
		this.mcp.set(definition.name, definition);
	}

	bindDiscovery() {
		this.listedDirect = undefined;
		this.mcp.clear();
		this.discovery = bindDiscoveryTools(this.session);
	}

	prepareDiscovery(options: SystemPromptOptions, record: boolean) {
		delete options.sections.mcp_servers;
		delete options.sections.codemode;
		const active = new Set(options.selectedTools);
		const mcp = this.session.mcp.current;
		const direct = new Set(options.selectedTools.filter(name => this.catalog.get(name)?.exposure === "direct"));
		if (record) this.listedDirect = direct;
		if (!active.has("codemode")) {
			const section = active.has("tool_search") && mcp?.section(active);
			if (section) options.sections.mcp_servers = section;
			return;
		}
		const section = scriptSection(this.callable(active), direct, mcp?.pendingNamespaces() ?? [],
			this.session.settingsManager.tools.value.codemode.inline_budget);
		if (section) options.sections.codemode = section;
		if (record) {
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
	private hiddenDeclarations = new Set<string>();

	installAgentToolHooks(): void {
		this.session.agent.beforeToolCall = (context, signal) => this.beforeToolCall(context, undefined, signal);
		this.session.agent.afterToolCall = (context) => this.afterToolCall(context);
	}

	private async beforeToolCall(
		{ toolCall, args }: BeforeToolCallContext,
		parentToolCallId?: string, signal?: AbortSignal,
	): Promise<BeforeToolCallResult | undefined> {
		if (parentToolCallId === undefined && this.getActiveToolNames().includes("codemode")) {
			if (toolCall.name === "tool_search") return { block: true, reason: "Use api() inside a codemode script." };
			if (this.isHidden(toolCall.name)) return { block: true, reason: "Codemode is active. Call this tool from a codemode script." };
		}
		await this.session.mcp.current?.beforeCall(toolCall.name, signal);
		const mcp = this.mcp.get(toolCall.name);
		if (mcp && parentToolCallId === undefined && !canDeclareTool(mcp)) return { block: true, reason: "Call this tool from codemode." };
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
			autoResizeImages: this.session.settingsManager.session.value.images.auto_resize,
			...(resizeOptions ? { resizeOptions } : {}),
		});

		return normalizedContent === content ? undefined : { content: normalizedContent };
	}

	readonly nestedToolCalls = new NestedToolCallRunner({
		isSequential: name => this.session.agent.toolExecution === "sequential" || this.catalog.get(name)?.executionMode === "sequential",
		runToolCall: (toolCall, parentId, signal, onUpdate) => {
			const assistantMessage = this.session.findLastAssistantMessage();
			assert(assistantMessage);
			return runToolCall(toolCall, {
				tools: this.callable(),
				assistantMessage,
				context: { messages: this.session.agent.state.messages, tools: this.session.agent.state.tools },
				beforeToolCall: (context) => this.beforeToolCall(context, parentId, signal),
				afterToolCall: (context) => this.afterToolCall(context, parentId),
				signal, onUpdate,
			});
		},
		observe: event => this.session.bindings.forward(event),
		emit: event => {
			if (event.type === "tool_execution_end" && !event.isError) {
				const mutation = nestedMutation(event.toolCallId, event.toolName, event.result);
				if (mutation) this.session.appendEntry(NESTED_MUTATION_ENTRY, mutation);
			}
			this.session.emit(event);
		},
	});

	isHidden(name: string): boolean { return this.hiddenDeclarations.has(name); }

	getActiveToolNames(): string[] {
		return this.session.agent.state.tools.map((t) => t.name);
	}

	getCallableToolNames(): string[] {
		return this.callable().map((t) => t.name);
	}

	getAllTools(): ToolInfo[] {
		const available: ToolInfo[] = Array.from(this.catalog.values(), definition => ({
			name: definition.name,
			description: definition.description,
			parameters: definition.parameters,
			...(definition.outputSchema !== undefined && { outputSchema: definition.outputSchema }),
			...(definition.promptGuidelines !== undefined && { promptGuidelines: definition.promptGuidelines }),
			exposure: definition.exposure,
			...(definition.namespace ? { namespace: definition.namespace } : {}),
			...(definition.annotations ? { annotations: { ...definition.annotations } } : {}),
		}));
		if (!this.catalog.has("powershell")) available.splice(available.filter(t => t.name === "read" || t.name === "bash").length, 0, unavailablePowerShell);
		return available;
	}

	setActiveToolsByName(toolNames: string[]): void {
		// 追加工具保留待恢复项，替换原集合则放弃尚未到达的工具。
		if (this.pendingMcp.size && this.getActiveToolNames().some(name => this.restored.has(name) && !toolNames.includes(name))) {
			this.pendingMcp.clear();
		}
		this.applyToolLoadout(toolNames);
	}

	callable(active: ReadonlySet<string> = new Set(this.getActiveToolNames())) {
		return [...this.catalog.values()].filter(tool => isIndirectExposure(tool.exposure) ||
			(tool.exposure === "direct" && active.has(tool.name)));
	}

	private applyToolLoadout(toolNames: string[]): void {
		const requested = new Set(toolNames);
		const kept = this.getActiveToolNames().filter((name) => requested.has(name));
		const tools = [...new Set([...kept, ...requested])].flatMap((name) => {
			const tool = this.catalog.get(name);
			return tool && tool.exposure !== "hidden" ? [tool] : [];
		});
		this.session.agent.state.tools = tools;
		if (tools.some(tool => tool.name === "codemode")) {
			// 生成目录后才到达的直接工具，本轮仍允许模型直接调用。
			this.hiddenDeclarations = new Set(tools.filter(({ name, exposure }) => name === "tool_search" ||
				isIndirectExposure(exposure) || (exposure === "direct" && (!this.listedDirect || this.listedDirect.has(name))))
				.map(tool => tool.name));
			return;
		}
		this.hiddenDeclarations = new Set(tools.filter(tool => !canDeclareTool(tool)).map(tool => tool.name));
		this.refreshSearch();
	}

	refreshSearch() {
		const active = new Set(this.getActiveToolNames());
		if (!active.has("tool_search") || active.has("codemode")) return;
		const needed = this.session.mcp.current?.hasPending() ||
			this.catalog.values().some(tool => !active.has(tool.name) && isSearchableTool(tool));
		if (needed) this.hiddenDeclarations.delete("tool_search");
		else this.hiddenDeclarations.add("tool_search");
	}

	promptOptions(record: boolean): SystemPromptOptions {
		const toolGuidelines: Record<string, string[]> = {};
		for (const [name, definition] of this.catalog) {
			if (definition.promptGuidelines) toolGuidelines[name] = definition.promptGuidelines;
		}
		const options: SystemPromptOptions = {
			cwd: this.session.cwd,
			skills: [...this.session.resources.skills.values()],
			selectedTools: this.getActiveToolNames(),
			hiddenTools: [...this.hiddenDeclarations],
			toolGuidelines,
			appendSystemPrompt: "",
			sections: {},
			contextFiles: [],
		};
		this.prepareDiscovery(options, record);
		return options;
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
		const next = initial ? [...initial] : previousActiveToolNames;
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
		return isMcpToolName(name) && this.catalog.get(name)?.exposure === "direct";
	}
}
