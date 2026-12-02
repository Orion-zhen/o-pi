import type { ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import type { CliRemoteWorkspace } from "../../harness/remote-workspaces/cli/run.ts";
import type { RemoteWorkspace } from "../../harness/remote-workspaces/workspace.ts";
import { remoteCliArgs } from "../../harness/remote-workspaces/connections/target.ts";
import type { TuiConfig } from "../types.ts";

/** Pi 为每次扩展初始化提供独立 API，非 TUI 模式不加载运行时。 */
export default function tuiExtension(pi: ExtensionAPI, workspace?: CliRemoteWorkspace): void {
	pi.on("session_start", async (event, ctx) => {
		if (ctx.mode !== "tui") return;
		let closing: Promise<void> | undefined;
		let dispose: (() => Promise<void>) | undefined;
		const close = (): Promise<void> => closing ??= Promise.resolve(dispose?.()).finally(offShutdown);
		const offShutdown = pi.on("session_shutdown", close);
		try {
			const { CONFIG_DEFINITIONS, loadMergedConfig } = await import("../../harness/config/loader.ts");
			const config = await loadMergedConfig<TuiConfig>(CONFIG_DEFINITIONS.tui);
			if (!config.enabled) return;
			const { bindTuiSession } = await import("./lifecycle.ts");
			if (closing) return;
			const session = bindTuiSession(pi, ctx, config, workspace, () => closing !== undefined);
			dispose = session.dispose;
			await session.start(event.reason === "startup");
		} catch (error) {
			await close();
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
			if (event.reason === "quit" && ctx.mode === "tui") {
				const { bindRemoteResumeHint } = await import("./remote-resume.ts");
				restoreOutput = bindRemoteResumeHint(ctx.sessionManager, remoteCliArgs(workspace.target), resumeFlags);
			}
		});
	} };
	return { extension, dispose: () => restoreOutput?.() };
}
