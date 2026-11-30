import { getCurrentTools } from "@earendil-works/pi-ai";
import type { Args, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { applyToolModifiers, isToolModifier } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/settings-manager.js";
import { workspaceShells } from "../shell-runtime/platform.ts";
import { isSearchModifier, toolEntries } from "./settings.ts";
import type { SshExtensionSession } from "../extensions/ssh-workspace.ts";
import { loadSshToolDefaults, type SshToolDefaults } from "./ssh.ts";

export type ToolStartupOptions = Pick<Args, "tools" | "noTools" | "noBuiltinTools" | "noExtensions">;

export function resolveToolDefaults(active: readonly string[], entries: readonly string[] | undefined, cli: readonly string[] = []): string[] {
	if (entries === undefined) return applyToolModifiers(active, cli);
	const names = entries.filter((name) => !isToolModifier(name));
	// 显式列表（包括空列表）替换可选工具，但不关闭自动搜索入口。
	const base = entries.length === 0 || names.length > 0 ? [...active.filter((name) => name === "tool_search"), ...names] : active;
	return applyToolModifiers([...new Set(base)], [...entries, ...cli]);
}

export function createSessionToolSelection(options: ToolStartupOptions, ssh?: SshExtensionSession, hasSelector?: (ctx: ExtensionContext) => boolean) {
	const cli = options.tools ?? [];
	const fixedTools = options.noTools || options.noBuiltinTools || cli.some(name => !isToolModifier(name));
	// 重载会更换扩展实例，但沿用同一个 sessionManager。不把尚未发送的选择写入历史。
	const reloadTools = new WeakMap<ExtensionContext["sessionManager"], string[]>();
	return (pi: ExtensionAPI, apply: (ctx: ExtensionContext, selection: string[], project: SshToolDefaults | undefined) => void | Promise<void>): void => {
		let project: SshToolDefaults | undefined;
		function select(ctx: ExtensionContext, active: string[], base = active) {
			if (fixedTools) return active;
			const entries = project ? project.entries : toolEntries(pi.getSettings().defaultTools);
			const history = ctx.sessionManager.getBranch().flatMap(entry => entry.type === "message" && entry.message.role === "system" ? [entry.message] : []);
			if (!history.length) return resolveToolDefaults(base, entries, cli);

			// 有 system 消息却没有工具增删，也可能是一次真正的空选择。
			const recorded = new Set(getCurrentTools(history).map(({ name }) => name));
			if (active.includes("tool_search")) recorded.add("tool_search");
			return applyToolModifiers([...recorded], [...entries?.filter(isSearchModifier) ?? [], ...cli]);
		}
		pi.on("session_shutdown", (event, ctx) => {
			if (event.reason === "reload") reloadTools.set(ctx.sessionManager, pi.getActiveTools());
		});
		pi.on("session_start", async (_event, ctx) => {
			const selection = reloadTools.get(ctx.sessionManager);
			reloadTools.delete(ctx.sessionManager);
			const active = pi.getActiveTools();
			if (fixedTools && !hasSelector?.(ctx)) return apply(ctx, selection ?? active, undefined);
			let base = active;
			if (ssh) {
				project = await loadSshToolDefaults(ssh, ctx, active, options.noExtensions);
				base = project.base;
			} else if (workspaceShells(process.platform)[0] !== "bash") base = active.filter(name => name !== "bash");
			return apply(ctx, selection ?? select(ctx, active, base), project);
		});
		pi.on("session_tree", (_event, ctx) => apply(ctx, select(ctx, pi.getActiveTools()), project));
	};
}
