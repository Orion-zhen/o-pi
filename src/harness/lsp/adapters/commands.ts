import type { CommandNotifications } from "../../runtime/session/tool-context.ts";

import type { WorkspaceSite } from "../../workspace/site.ts";
import type { LspQuery, LspReport } from "../report.ts";

export interface LspCommands {
	report(root: string, query: LspQuery): Promise<LspReport>;
	reload(): Promise<void>;
}
export function lspCommand(manager: LspCommands, cwd: WorkspaceSite["cwd"]) {
	return {
		name: "lsp",
		description: "Show or reload internal LSP status",
		getArgumentCompletions: (prefix: string) => [
			{ value: "status", label: "status", description: "查看 LSP 状态" },
			{ value: "reload", label: "reload", description: "重载 LSP 服务" },
			{ value: "diagnostics", label: "diagnostics", description: "查看诊断，可追加文件路径" },
		].filter((item) => item.value.startsWith(prefix.trimStart())),
		async handler(args: string, ctx: { cwd: string } & CommandNotifications) {
			await handleLspCommand(manager, cwd(ctx), args, ctx);
		},
	};
}

async function handleLspCommand(manager: LspCommands, root: string, args: string, ctx: CommandNotifications): Promise<void> {
	const [command, ...rest] = args.trim().split(/\s+/).filter(Boolean);
	if (command === "reload") {
		await manager.reload();
		ctx.ui.notify("LSP reloaded", "info");
		return;
	}
	if (command === undefined || command === "status" || command === "diagnostics") {
		const target = rest.join(" ").trim();
		const report = await manager.report(root, command === "diagnostics" ? ["diagnostics", target || null] : ["status"]);
		ctx.ui.notify(report.text, report.level);
		return;
	}
	ctx.ui.notify("usage: /lsp | /lsp status | /lsp reload | /lsp diagnostics [path]", "warning");
}
