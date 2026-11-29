import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { SshWorkspace } from "../../harness/ssh/workspace.ts";
import type { TuiRuntime } from "./lifecycle.ts";

export type TuiSshWorkspace = Pick<SshWorkspace, "host" | "root" | "worktreeGit">;

/** Pi 为每次扩展初始化提供独立 API，非 TUI 模式不加载运行时。 */
export default function tuiExtension(pi: ExtensionAPI, workspace?: TuiSshWorkspace): void {
	let runtime: TuiRuntime | undefined;
	pi.on("session_start", async (event, ctx) => {
		if (ctx.mode !== "tui") return;
		try {
			const module = await import("./lifecycle.ts");
			runtime ??= module.createTuiRuntime(pi, workspace);
			await runtime.startSession(ctx, event.reason === "startup");
		} catch (error) {
			await runtime?.dispose();
			throw error;
		}
	});
}
