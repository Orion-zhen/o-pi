import type { Args, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { branchToolSelection, isToolModifier } from "./selection.ts";
import type { LoadToolDefaults, ToolDefaults } from "./source.ts";

export type ToolStartupOptions = Pick<Args, "tools" | "noTools" | "noBuiltinTools" | "noExtensions">;

export function createSessionToolSelection(options: ToolStartupOptions, load: LoadToolDefaults, hasSelector?: (ctx: ExtensionContext) => boolean) {
	const cli = options.tools ?? [];
	const fixedTools = options.noTools || options.noBuiltinTools || cli.some(name => !isToolModifier(name));
	// 扩展重载后沿用同一个 sessionManager。未发送的选择只保存在内存中。
	const reloadTools = new WeakMap<ExtensionContext["sessionManager"], string[]>();

	function select(ctx: ExtensionContext, active: string[], base: string[], defaults: ToolDefaults): string[] {
		return fixedTools ? active : branchToolSelection(ctx.sessionManager.getBranch(), active, base, defaults.entries, cli);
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
			defaults = await load({ readDefaultTools: () => pi.getSettings().defaultTools, ctx, active, noExtensions: !!options.noExtensions, readSettings: !fixedTools || !!hasSelector?.(ctx) });
			return apply(ctx, reloaded ?? select(ctx, active, defaults.base, defaults), defaults);
		});
		pi.on("session_tree", (_event, ctx) => {
			const active = pi.getActiveTools();
			return apply(ctx, select(ctx, active, active, defaults), defaults);
		});
	};
}
