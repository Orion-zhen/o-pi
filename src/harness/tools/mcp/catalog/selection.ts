import { mcpNamespace, mcpServerSummary } from "@earendil-works/pi-mcp";
import { isIndirectExposure } from "../../discovery/search.ts";
import { configuredExposures } from "../server.ts";
import { mcpToolOwner, readMcpChoices, MCP_TOOL_CHOICES, MCP_SERVER_CHOICES } from "./choices.ts";
import type { McpServerConfig, McpExposure, LoadedMcpConfig } from "../types.ts";
import type { McpDefinition } from "./definition.ts";
import type { SessionManager } from "../../../session/history/manager.ts";
import type { ToolSelectionItem } from "../../defaults/types.ts";
import type { McpCatalogTools } from "./tools.ts";
import { getMcpToolExposure } from "../validate.ts";

type SelectionItem = ToolSelectionItem & { mcp: true; mcpServer?: { name: string; tool: string; exposure: McpExposure } };
type Choice = { definition: McpDefinition; mcpServer: SelectionItem["mcpServer"] };

/** 只控制会话工具暴露，不管理 MCP 连接。 */
export class McpToolSelection {
	private tools = new Map<string, Choice>();
	private choices = readMcpChoices([]);
	private readonly configuredServers: Map<string, McpServerConfig>;
	private readonly discovering = new Map<string, string>();
	readonly pending = new Map<string, string>();

	constructor(private catalog: Pick<McpCatalogTools, "registerTool"> & { appendEntry(type: string, data: Record<string, boolean>): void }, private changed: () => void, loaded: LoadedMcpConfig) {
		this.configuredServers = new Map(loaded.servers.map(({ name, config }) => [name, config]));
		for (const entry of loaded.servers) {
			if (entry.config.enabled !== false && [...configuredExposures(entry)].some(isIndirectExposure)) {
				this.discovering.set(entry.name, mcpServerSummary(entry.config.description, undefined));
			}
		}
	}

	discovered(name: string) {
		this.discovering.delete(name);
		this.pending.delete(mcpNamespace(name));
	}

	private serverInfo(tool: Pick<McpDefinition, "label" | "namespace">): SelectionItem["mcpServer"] {
		const owner = mcpToolOwner(tool);
		if (!owner) return;
		const config = this.configuredServers.get(owner.name);
		if (!config) throw new Error(`缺少 MCP 服务配置：${owner.name}`);
		return { ...owner, exposure: getMcpToolExposure(config, owner.tool) };
	}

	private serverEnabled(tool: Choice): boolean {
		return !tool.mcpServer || this.choices.servers.get(tool.mcpServer.name) !== false;
	}

	private apply(tool: Choice) {
		const { definition } = tool;
		const enabled = this.serverEnabled(tool) && this.choices.tools.get(definition.name) !== false;
		this.catalog.registerTool(enabled ? definition : { ...definition, exposure: "hidden" });
	}

	readonly register = (definition: McpDefinition) => {
		const tool = { definition, mcpServer: definition.exposure === "hidden" ? undefined : this.serverInfo(definition) };
		this.tools.set(definition.name, tool);
		this.apply(tool);
	};

	list(activeTools: readonly string[]): SelectionItem[] {
		const active = new Set(activeTools);
		return [...this.tools.values()].filter((tool) => tool.definition.exposure !== "hidden").map((tool) => {
			const { name, description, exposure } = tool.definition;
			const available = this.serverEnabled(tool);
			return {
				name, description, exposure, mcp: true,
				...(tool.mcpServer ? { mcpServer: tool.mcpServer } : {}),
				...(available ? { available: true, enabled: this.choices.tools.get(name) !== false && (exposure === "codemode" || exposure === "deferred" || active.has(name)) }
					: { available: false, enabled: false }),
			};
		});
	}

	set(name: string, enabled: boolean): boolean {
		const tool = this.tools.get(name);
		if (!tool) return false;
		if (tool.definition.exposure !== "hidden" && this.serverEnabled(tool)) {
			this.choices.tools.set(name, enabled);
			this.apply(tool);
			this.catalog.appendEntry(MCP_TOOL_CHOICES, Object.fromEntries(this.choices.tools));
			this.changed();
		}
		return true;
	}

	setServers(names: readonly string[], enabled: boolean): void {
		const servers = new Set([...this.tools.values()].flatMap((tool) => tool.mcpServer ? [tool.mcpServer.name] : []));
		const changed = new Set(names.filter((name) => servers.has(name) && (this.choices.servers.get(name) !== false) !== enabled));
		if (!changed.size) return;
		for (const name of changed) this.choices.servers.set(name, enabled);
		for (const tool of this.tools.values()) if (tool.mcpServer && changed.has(tool.mcpServer.name)) this.apply(tool);
		this.catalog.appendEntry(MCP_SERVER_CHOICES, Object.fromEntries(this.choices.servers));
		this.changed();
	}

	restore(manager: SessionManager): void {
		this.choices = readMcpChoices(manager.getBranch());
		this.pending.clear();
		for (const [name, summary] of this.discovering) {
			if (this.choices.servers.get(name) !== false) this.pending.set(mcpNamespace(name), summary);
		}
		for (const tool of this.tools.values()) this.apply(tool);
		this.changed();
	}
}
