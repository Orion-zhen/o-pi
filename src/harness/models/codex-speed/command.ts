import type { EntryWriter } from "../../session/contracts.ts";
import type { CommandNotifications } from "../../session/tools/context.ts";
import { setCodexSpeed } from "./state.ts";
import { CODEX_SPEEDS, isCodexSpeed } from "./types.ts";

export function speedCommand(pi: EntryWriter) {
	return {
		name: "codex-speed",
		description: "Set OpenAI speed: normal|fast|ultrafast.",
		getArgumentCompletions: (prefix: string) => CODEX_SPEEDS
			.filter((speed) => speed.startsWith(prefix.trim()))
			.map((speed) => ({ value: speed, label: speed })),
		async handler(args: string, ctx: Pick<import("../../session/tools/context.ts").ToolContext, "model" | "sessionManager"> & CommandNotifications) {
			const speed = args.trim();
			if (!isCodexSpeed(speed)) {
				ctx.ui.notify("Usage: /codex-speed normal|fast|ultrafast", "error");
				return;
			}
			setCodexSpeed(ctx.model?.provider, speed, ctx.sessionManager.getBranch(), (type, data) => pi.appendEntry(type, data));
			ctx.ui.notify(`Codex speed: ${speed}`, "info");
		},
	};
}
