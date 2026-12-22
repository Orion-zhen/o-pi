import assert from "node:assert/strict";
import { type AgentMessage, type AgentToolCall, runToolCall, type ToolCallHooks } from "@earendil-works/pi-agent-core";
import { toCodemodeIdentifier } from "@earendil-works/pi-codemode/names";
import type { ToolInfo } from "../../tools/discovery/directory.ts";
import { NestedToolCallRunner } from "../../tools/nested-calls.ts";
import { nestedMutation, NESTED_MUTATION_ENTRY } from "../history/nested-mutation.ts";
import { scriptSection } from "../../tools/discovery/codemode.ts";
import type { BoundTool } from "./catalog.ts";
import { normalizeToolResultImages } from "../../tools/result-images.ts";
import type { SystemPromptOptions } from "../../context/system-prompt/options.ts";
import type { WorkspaceSession } from "../workspace-session.ts";
import { isIndirectExposure, isSearchableTool } from "../../tools/discovery/search.ts";

export class SessionTools {
	constructor(private session: WorkspaceSession) {}

	private listedDirect: Set<string> | undefined;
	private hiddenDeclarations = new Set<string>();

	private tool(name: string): BoundTool | undefined {
		return this.session.tools.catalog.get(name) ?? this.session.mcp.catalog.get(name);
	}

	prepareDiscovery(sections: SystemPromptOptions["discovery"], record: boolean, selected = this.getActiveToolNames()) {
		delete sections.mcp_servers;
		delete sections.codemode;
		const active = new Set(selected);
		const mcp = this.session.mcp.current;
		const direct = new Set(selected.filter(name => this.tool(name)?.exposure === "direct"));
		if (record) this.listedDirect = direct;
		if (!active.has("codemode")) {
			const section = active.has("tool_search") && mcp?.section(active);
			if (section) sections.mcp_servers = section;
			return;
		}
		const section = scriptSection(this.callable(active), direct, mcp?.pendingNamespaces() ?? [],
			this.session.settingsManager.tools.value.codemode.inline_budget);
		if (section) sections.codemode = section;
		if (record) this.setActiveToolsByName(selected);
	}

	isSequential(name: string) {
		return this.tool(name)?.executionMode === "sequential";
	}

	readonly missingToolError = ({ name }: AgentToolCall) => {
		const tool = this.tool(name);
		if (!tool || !isIndirectExposure(tool.exposure)) return;
		const active = this.getActiveToolNames();
		if (!active.includes("codemode") || active.includes(name)) return;
		return `Use codemode: await tools.${toCodemodeIdentifier(name)}(args)`;
	};

	hooks(parentToolCallId?: string) {
		const topLevel = parentToolCallId === undefined;
		const callFields = ({ name, id }: AgentToolCall, args: unknown) => ({
			toolName: name, toolCallId: id, ...(!topLevel && { parentToolCallId }), input: args as Record<string, unknown>,
		});
		return {
			...(topLevel && { missingToolError: this.missingToolError }),
			beforeToolCall: async ({ toolCall, args }, signal) => {
				if (topLevel && this.session.state.tools.some(tool => tool.name === "codemode")) {
					if (toolCall.name === "tool_search") return { block: true, reason: "Use api() inside a codemode script." };
					if (this.isHidden(toolCall.name)) return { block: true, reason: "Codemode is active. Call this tool from a codemode script." };
				}
				await this.session.mcp.current?.beforeCall(toolCall.name, signal);
				if (topLevel && this.tool(toolCall.name)?.scriptOnly) return { block: true, reason: "Call this tool from codemode." };
				return this.session.tools.beforeCall({ type: "tool_call", ...callFields(toolCall, args) }, signal);
			},
			afterToolCall: async ({ toolCall, args, result, isError }) => {
				await this.session.tools.afterCall({
					type: "tool_result", ...callFields(toolCall, args), content: result.content, details: result.details, isError,
					...(result.structuredContent !== undefined && { structuredContent: result.structuredContent }),
					...(result.usage && { usage: result.usage }),
				});
				const { content } = result;
				const resizeOptions = this.session.model?.inputLimits?.images?.resize;
				const normalized = await normalizeToolResultImages(content, {
					autoResizeImages: this.session.settingsManager.session.value.images.auto_resize,
					...(resizeOptions && { resizeOptions }),
				});
				return normalized === content ? undefined : { content: normalized };
			},
		} satisfies ToolCallHooks;
	}

	readonly nestedToolCalls = new NestedToolCallRunner({
		isSequential: name => this.isSequential(name),
		runToolCall: (toolCall, parentId, signal, onUpdate) => {
			const assistantMessage = this.session.findLastAssistantMessage();
			assert(assistantMessage);
			return runToolCall(toolCall, {
				tools: this.callable(),
				assistantMessage,
				context: { messages: this.session.messages, tools: this.session.state.tools },
				...this.hooks(parentId), signal, onUpdate,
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
		return this.session.state.tools.map(tool => tool.name);
	}

	getAllTools(): ToolInfo[] {
		return [...this.session.tools.builtinTools, ...this.session.mcp.catalog.values()];
	}

	restore(names: readonly string[]) {
		this.listedDirect = undefined;
		this.setActiveToolsByName(names);
	}

	callable(active: ReadonlySet<string> = new Set(this.getActiveToolNames())) {
		return [...this.session.tools.catalog.values(), ...this.session.mcp.catalog.values()].filter(tool => isIndirectExposure(tool.exposure) ||
			(tool.exposure === "direct" && active.has(tool.name)));
	}

	setActiveToolsByName(toolNames: readonly string[]): void {
		const remaining = new Set(toolNames);
		const kept: string[] = [];
		for (const { name } of this.session.state.tools) if (remaining.delete(name)) kept.push(name);
		const tools = [...kept, ...remaining].flatMap(name => {
			const tool = this.tool(name);
			return tool && tool.exposure !== "hidden" && !tool.scriptOnly ? [tool] : [];
		});
		this.session.state.tools = tools;
		const codemode = tools.some(tool => tool.name === "codemode");
		this.hiddenDeclarations.clear();
		if (!codemode) return this.refreshSearch();
		// 生成目录后才到达的直接工具，本轮仍允许模型直接调用。
		for (const { name, exposure } of tools) {
			if (name === "tool_search" || isIndirectExposure(exposure) || (exposure === "direct" && (!this.listedDirect || this.listedDirect.has(name)))) {
				this.hiddenDeclarations.add(name);
			}
		}
	}

	refreshSearch() {
		const active = new Set(this.getActiveToolNames());
		if (!active.has("tool_search") || active.has("codemode")) return;
		const needed = this.session.mcp.current?.hasPending() ||
			this.session.mcp.catalog.values().some(tool => !active.has(tool.name) && isSearchableTool(tool));
		if (needed) this.hiddenDeclarations.delete("tool_search");
		else this.hiddenDeclarations.add("tool_search");
	}

	promptOptions(record: boolean): SystemPromptOptions {
		const selectedTools = this.getActiveToolNames();
		const discovery = {};
		this.prepareDiscovery(discovery, record, selectedTools);
		const visibleTools = selectedTools.filter(name => !this.isHidden(name));
		return {
			selectedTools, visibleTools, discovery,
			toolGuidelines: visibleTools.flatMap(name => this.tool(name)?.promptGuidelines ?? []),
			skills: [...this.session.resources.skills.values()],
		};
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
}
