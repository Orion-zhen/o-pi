import type { CommandNotifications } from "../../runtime/session/tool-context.ts";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import type { WorkspaceSite } from "../../workspace/site.ts";
import type { LspQuery, LspReport } from "../report.ts";

export interface LspCommands {
	report(root: string, query: LspQuery): Promise<LspReport>;
	reload(): Promise<void>;
}
type LspCommandApi = Pick<ExtensionAPI, "registerCommand">;

/** 注册用户调试命令；不注册任何模型可见 lsp tool。 */
export function registerLspCommands(pi: LspCommandApi, manager: LspCommands, cwd: WorkspaceSite["cwd"]): void {
	pi.registerCommand("lsp", lspCommand(manager, cwd));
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
		async handler(args: string, ctx: Pick<ExtensionCommandContext, "cwd"> & CommandNotifications) {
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
