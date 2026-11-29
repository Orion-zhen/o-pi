import { getCurrentTools } from "@earendil-works/pi-ai";
import type { Args, ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { applyToolModifiers, DEFAULT_TOOL_NAMES, isToolModifier } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/settings-manager.js";
import { isMcpToolName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/mcp-servers.js";

import { workspaceShells } from "../shell-runtime/platform.ts";

export type ToolStartupOptions = Pick<Args, "tools" | "noTools" | "noBuiltinTools">;

/** SDK 的原始 settings 没有校验。与 getDefaultTools 一致，非数组按空列表处理。 */
export function toolEntries(value: unknown): string[] | undefined {
	if (value === undefined) return undefined;
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function isSearchModifier(entry: string): boolean {
	return entry === "+tool_search" || entry === "-tool_search";
}

export function resolveToolDefaults(active: readonly string[], entries: readonly string[] | undefined, cli: readonly string[] = []): string[] {
	if (entries === undefined) return applyToolModifiers(active, cli);
	const names = entries.filter((name) => !isToolModifier(name));
	// 显式列表（包括空列表）替换可选工具，但不关闭自动搜索入口。
	const base = entries.length === 0 || names.length > 0 ? [...active.filter((name) => name === "tool_search"), ...names] : active;
	return applyToolModifiers([...new Set(base)], [...entries, ...cli]);
}

interface SshToolDefaults {
	platform: NodeJS.Platform;
	noExtensions?: true;
}

function sshToolDefaults({ platform, noExtensions }: SshToolDefaults): string[] {
	const [shell] = workspaceShells(platform);
	const base = DEFAULT_TOOL_NAMES.map(name => name === "bash" ? shell : name);
	return noExtensions ? base : [...base, "ls", "find", "grep", "skill", "webfetch", "websearch", "tool_search"];
}

function sessionToolSelection(pi: Pick<ExtensionAPI, "getActiveTools" | "getSettings">, options: ToolStartupOptions,
	branch: readonly SessionEntry[], event: "session_start" | "session_tree", sshDefaults: readonly string[] | undefined): string[] {
	const active = pi.getActiveTools();
	if (options.noTools || options.noBuiltinTools || options.tools?.some((name) => !isToolModifier(name))) return active;
	const entries = sshDefaults === undefined ? toolEntries(pi.getSettings().defaultTools) : undefined;
	const history = branch.flatMap((entry) => entry.type === "message" && entry.message.role === "system" ? [entry.message] : []);
	if (!history.length) {
		let base = active;
		if (event === "session_start") {
			// SSH 替换宿主的默认工具集合。已注册的 MCP 工具沿用 MCP 配置。
			if (sshDefaults !== undefined) base = [...sshDefaults, ...active.filter(isMcpToolName)];
			else if (workspaceShells(process.platform)[0] !== "bash") base = active.filter(name => name !== "bash");
		}
		return resolveToolDefaults(base, entries, options.tools);
	}

	// 有 system 消息却没有工具增删，也可能是一次真正的空选择。
	const recorded = new Set(getCurrentTools(history).map(({ name }) => name));
	if (active.includes("tool_search")) recorded.add("tool_search");
	return applyToolModifiers([...recorded], [...entries?.filter(isSearchModifier) ?? [], ...options.tools ?? []]);
}

export function createSessionToolSelection(options: ToolStartupOptions, ssh?: SshToolDefaults) {
	const sshDefaults = ssh === undefined ? undefined : sshToolDefaults(ssh);
	// 重载会更换扩展实例，但沿用同一个 sessionManager。不把尚未发送的选择写入历史。
	const reloadTools = new WeakMap<ExtensionContext["sessionManager"], string[]>();
	return (pi: ExtensionAPI, apply: (ctx: ExtensionContext, selection: string[]) => void | Promise<void>): void => {
		pi.on("session_shutdown", (event, ctx) => {
			if (event.reason === "reload") reloadTools.set(ctx.sessionManager, pi.getActiveTools());
		});
		pi.on("session_start", (event, ctx) => {
			const selection = reloadTools.get(ctx.sessionManager);
			reloadTools.delete(ctx.sessionManager);
			return apply(ctx, selection ?? sessionToolSelection(pi, options, ctx.sessionManager.getBranch(), event.type, sshDefaults));
		});
		pi.on("session_tree", (event, ctx) => apply(ctx, sessionToolSelection(pi, options, ctx.sessionManager.getBranch(), event.type, sshDefaults)));
	};
}
