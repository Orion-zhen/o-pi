import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CliRemoteWorkspace } from "../../harness/remote-workspaces/cli/run.ts";
import type { TuiConfig } from "../types.ts";
import { MathInitialization } from "../chat/math/initialization.ts";
import { recordUserMessageTimestamp, resetUserMessageTimestamps } from "../chat/message-timestamp.ts";
import { TuiSession } from "./session.ts";
import { collectUserMessages } from "./snapshot.ts";
import { CODEX_SPEED_CHANGED } from "../../harness/codex-speed/state.ts";

export function bindTuiSession(
	pi: ExtensionAPI, ctx: ExtensionContext, config: TuiConfig, workspace: CliRemoteWorkspace | undefined, isClosed: () => boolean,
) {
	const session = new TuiSession(pi, ctx, config, workspace, isClosed);
	const math = new MathInitialization(ctx, config.math, () => session.redraw());
	const resetTimestamps = () => resetUserMessageTimestamps(collectUserMessages(ctx));
	const refreshBranch = () => { void session.refreshBranch(); };
	const refresh = () => session.refresh();
	// Pi 此时已接受输入，读取历史和远端分支期间也要响应事件。
	const unsubscribe = [
		pi.on("agent_start", () => {
			math.cancel();
			session.refresh("running");
			session.leaveHome();
		}),
		pi.on("turn_end", () => session.refresh("running")),
		pi.on("ui_prompt_start", () => {
			if (session.status === "running") session.refresh("waiting");
		}),
		pi.on("ui_prompt_end", () => {
			if (session.status === "waiting") session.refresh("running");
		}),
		pi.on("agent_settled", () => {
			session.refresh("ready");
			refreshBranch();
			math.schedule();
		}),
		pi.on("message_start", ({ message }) => {
			if (message.role === "user") recordUserMessageTimestamp(message);
		}),
		pi.on("session_compact", resetTimestamps),
		pi.on("session_tree", () => { resetTimestamps(); refresh(); }),
		pi.on("session_info_changed", refresh),
		pi.on("model_select", refresh),
		pi.on("thinking_level_select", refresh),
		pi.events.on(CODEX_SPEED_CHANGED, refresh),
		pi.events.on("opi:remote-user-bash-end", refreshBranch),
	];
	return {
		async start(replaySessionMessages: boolean) {
			await session.start(replaySessionMessages);
			if (!isClosed()) math.schedule();
		},
		dispose() {
			for (const off of unsubscribe) off();
			math.dispose();
			return session.dispose();
		},
	};
}
