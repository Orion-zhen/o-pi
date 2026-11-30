import type { ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import type { CliSshWorkspace } from "../../harness/ssh/cli.ts";
import type { SshWorkspace } from "../../harness/ssh/workspace.ts";
import type { TuiRuntime } from "./lifecycle.ts";

export type TuiSshWorkspace = CliSshWorkspace;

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

export function bindSshTui(workspace: SshWorkspace, resumeFlags: string[]) {
	let restoreOutput: (() => void) | undefined;
	const extension: InlineExtension = { name: "ssh-input", factory(pi) {
		let editor: ReturnType<typeof import("../editor/ssh-input.ts").installSshInput> | undefined;
		pi.on("session_start", async (_event, ctx) => {
			if (ctx.mode === "tui") editor = (await import("../editor/ssh-input.ts")).installSshInput(ctx.ui, workspace);
		});
		pi.on("input", event => editor?.input(event));
		pi.on("session_shutdown", async (event, ctx) => {
			editor?.dispose();
			editor = undefined;
			if (event.reason === "quit" && ctx.mode === "tui" && process.stdout.isTTY) {
				const { bindSshResumeHint } = await import("./ssh-resume.ts");
				restoreOutput = bindSshResumeHint(ctx.sessionManager, `${workspace.host}:${workspace.root}`, resumeFlags);
			}
		});
	} };
	return { extension, dispose: () => restoreOutput?.() };
}
