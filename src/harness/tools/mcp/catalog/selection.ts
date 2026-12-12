import { readMcpChoices, MCP_TOOL_CHOICES, MCP_SERVER_CHOICES } from "./choices.ts";
import type { McpExposure } from "../types.ts";
import type { StartedServer } from "../server.ts";
import type { McpDefinition } from "./definition.ts";
import type { SessionManager } from "../../../session/history/manager.ts";
import type { ToolSelectionItem } from "../../defaults/types.ts";
import { isIndirectExposure } from "../../discovery/search.ts";

type SelectionItem = ToolSelectionItem & { mcp: true; mcpServer?: { name: string; tool: string; exposure: McpExposure } };
type Owner = { server: StartedServer; tool: string; exposure: McpExposure };
type Choice = { definition: McpDefinition; owner: Owner | undefined };

/** 只控制会话工具暴露，不管理 MCP 连接。共享资源工具没有单一归属。 */
export class McpToolSelection {
	private tools = new Map<string, Choice>();
	private choices = readMcpChoices([]);

	constructor(private catalog: { registerTool(tool: McpDefinition): void; appendEntry(type: string, data: Record<string, boolean>): void }, private changed: () => void) {}

	serverEnabled(name: string): boolean { return this.choices.servers.get(name) !== false; }
	ownerOf(name: string) { return this.tools.get(name)?.owner; }

	private available({ owner }: Choice) {
		return !owner || this.serverEnabled(owner.server.entry.name);
	}

	private apply(tool: Choice) {
		const { definition } = tool;
		const enabled = this.available(tool) && this.choices.tools.get(definition.name) !== false;
		this.catalog.registerTool(enabled ? definition : { ...definition, exposure: "hidden" });
	}

	register(definition: McpDefinition, owner?: Owner) {
		const tool = { definition, owner };
		this.tools.set(definition.name, tool);
		this.apply(tool);
	}

	withdrawMissing(server: StartedServer, current: ReadonlySet<string>) {
		for (const { definition, owner } of this.tools.values()) {
			if (owner?.server !== server || definition.exposure === "hidden" || current.has(definition.name)) continue;
			// 保留归属，重连后仍使用同一工具名。
			this.register({ ...definition, exposure: "hidden" }, owner);
		}
	}

	list(activeTools: readonly string[]): SelectionItem[] {
		const active = new Set(activeTools);
		return [...this.tools.values()].filter(tool => tool.definition.exposure !== "hidden").map(tool => {
			const { definition: { name, description, exposure }, owner } = tool;
			return {
				name, description, exposure, mcp: true,
				...(owner && { mcpServer: { name: owner.server.entry.name, tool: owner.tool, exposure: owner.exposure } }),
				...(this.available(tool) ? { available: true, enabled: this.choices.tools.get(name) !== false && (isIndirectExposure(exposure) || active.has(name)) }
					: { available: false, enabled: false }),
			};
		});
	}

	set(name: string, enabled: boolean): boolean {
		const tool = this.tools.get(name);
		if (!tool) return false;
		if (tool.definition.exposure === "hidden" || !this.available(tool)) return true;
		this.choices.tools.set(name, enabled);
		this.apply(tool);
		this.catalog.appendEntry(MCP_TOOL_CHOICES, Object.fromEntries(this.choices.tools));
		this.changed();
		return true;
	}

	setServers(names: readonly string[], enabled: boolean): void {
		const servers = new Set([...this.tools.values()].flatMap(({ definition, owner }) =>
			owner && definition.exposure !== "hidden" ? [owner.server.entry.name] : []));
		const changed = new Set(names.filter(name => servers.has(name) && this.serverEnabled(name) !== enabled));
		if (!changed.size) return;
		for (const name of changed) this.choices.servers.set(name, enabled);
		for (const tool of this.tools.values()) if (tool.owner && changed.has(tool.owner.server.entry.name)) this.apply(tool);
		this.catalog.appendEntry(MCP_SERVER_CHOICES, Object.fromEntries(this.choices.servers));
		this.changed();
	}

	restore(manager: SessionManager): void {
		this.choices = readMcpChoices(manager.getBranch());
		for (const tool of this.tools.values()) this.apply(tool);
		this.changed();
	}
}
