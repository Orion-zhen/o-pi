import type { ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import type { CliRemoteWorkspace } from "../../harness/remote-workspaces/cli/run.ts";
import type { RemoteWorkspace } from "../../harness/remote-workspaces/workspace.ts";
import { remoteCliArgs } from "../../harness/remote-workspaces/connections/target.ts";
import type { TuiRuntime } from "./lifecycle.ts";

export type TuiRemoteWorkspace = CliRemoteWorkspace;

/** Pi 为每次扩展初始化提供独立 API，非 TUI 模式不加载运行时。 */
export default function tuiExtension(pi: ExtensionAPI, workspace?: TuiRemoteWorkspace): void {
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

export function bindRemoteTui(workspace: RemoteWorkspace, resumeFlags: string[]) {
	let restoreOutput: (() => void) | undefined;
	const extension: InlineExtension = { name: "remote-input", factory(pi) {
		let editor: ReturnType<typeof import("../editor/remote-input.ts").installRemoteInput> | undefined;
		pi.on("session_start", async (_event, ctx) => {
			if (ctx.mode === "tui") editor = (await import("../editor/remote-input.ts")).installRemoteInput(ctx.ui, workspace);
		});
		pi.on("input", event => editor?.input(event));
		pi.on("session_shutdown", async (event, ctx) => {
			editor?.dispose();
			editor = undefined;
			if (event.reason === "quit" && ctx.mode === "tui" && process.stdout.isTTY) {
				const { bindRemoteResumeHint } = await import("./remote-resume.ts");
				restoreOutput = bindRemoteResumeHint(ctx.sessionManager, remoteCliArgs(workspace.target), resumeFlags);
			}
		});
	} };
	return { extension, dispose: () => restoreOutput?.() };
}
