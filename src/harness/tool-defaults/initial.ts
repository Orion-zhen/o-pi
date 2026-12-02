import { getCurrentTools } from "@earendil-works/pi-ai";
import type { Args, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { applyToolModifiers, isToolModifier } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/settings-manager.js";
import { isSearchModifier } from "./settings.ts";
import { resolveToolDefaults, type LoadToolDefaults, type ToolDefaults } from "./source.ts";

export type ToolStartupOptions = Pick<Args, "tools" | "noTools" | "noBuiltinTools" | "noExtensions">;

export function createSessionToolSelection(options: ToolStartupOptions, load: LoadToolDefaults, hasSelector?: (ctx: ExtensionContext) => boolean) {
	const cli = options.tools ?? [];
	const fixedTools = options.noTools || options.noBuiltinTools || cli.some(name => !isToolModifier(name));
	// 扩展重载后沿用同一个 sessionManager。未发送的选择只保存在内存中。
	const reloadTools = new WeakMap<ExtensionContext["sessionManager"], string[]>();

	function select(ctx: ExtensionContext, active: string[], base: string[], defaults: ToolDefaults): string[] {
		if (fixedTools) return active;
		const { entries } = defaults;
		const history = ctx.sessionManager.getBranch().flatMap(entry => entry.type === "message" && entry.message.role === "system" ? [entry.message] : []);
		if (history.length === 0) return resolveToolDefaults(base, entries, cli);

		// 有 system 消息但没有工具声明时，恢复空选择。
		const recorded = new Set(getCurrentTools(history).map(tool => tool.name));
		if (active.includes("tool_search")) recorded.add("tool_search");
		return applyToolModifiers([...recorded], [...entries?.filter(isSearchModifier) ?? [], ...cli]);
	}

	return (pi: ExtensionAPI, apply: (ctx: ExtensionContext, selection: string[], defaults: ToolDefaults) => void | Promise<void>): void => {
		let defaults: ToolDefaults;
		pi.on("session_shutdown", (event, ctx) => {
			if (event.reason === "reload") reloadTools.set(ctx.sessionManager, pi.getActiveTools());
		});
		pi.on("session_start", async (_event, ctx) => {
			const reloaded = reloadTools.get(ctx.sessionManager);
			reloadTools.delete(ctx.sessionManager);
			const active = pi.getActiveTools();
			defaults = await load({ pi, ctx, active, noExtensions: !!options.noExtensions, readSettings: !fixedTools || !!hasSelector?.(ctx) });
			return apply(ctx, reloaded ?? select(ctx, active, defaults.base, defaults), defaults);
		});
		pi.on("session_tree", (_event, ctx) => {
			const active = pi.getActiveTools();
			return apply(ctx, select(ctx, active, active, defaults), defaults);
		});
	};
}
