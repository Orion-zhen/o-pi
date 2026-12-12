import type { CommandNotifications } from "../runtime/session/tool-context.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CODEX_SPEED_CHANGED, speedPayload, setCodexSpeed } from "../codex-speed/state.ts";
import { CODEX_SPEEDS, isCodexSpeed } from "../codex-speed/types.ts";

export function registerSpeedCommand(pi: Pick<ExtensionAPI, "registerCommand" | "events" | "appendEntry">): void {
	pi.registerCommand("codex-speed", speedCommand(pi));
}

export function speedCommand(pi: Pick<ExtensionAPI, "events" | "appendEntry">) {
	return {
		name: "codex-speed",
		description: "Set OpenAI speed: normal|fast|ultrafast.",
		getArgumentCompletions: (prefix: string) => CODEX_SPEEDS
			.filter((speed) => speed.startsWith(prefix.trim()))
			.map((speed) => ({ value: speed, label: speed })),
		async handler(args: string, ctx: Pick<ExtensionContext, "model" | "sessionManager"> & CommandNotifications) {
			const speed = args.trim();
			if (!isCodexSpeed(speed)) {
				ctx.ui.notify("Usage: /codex-speed normal|fast|ultrafast", "error");
				return;
			}
			if (setCodexSpeed(ctx.model?.provider, speed, ctx.sessionManager.getBranch(), (type, data) => pi.appendEntry(type, data))) {
				pi.events.emit(CODEX_SPEED_CHANGED, undefined);
			}
			ctx.ui.notify(`Codex speed: ${speed}`, "info");
		},
	};
}

export default function codexSpeedExtension(pi: ExtensionAPI) {
	registerSpeedCommand(pi);
	pi.on("before_provider_request", (event, ctx) => speedPayload(event.payload, ctx.model?.provider, ctx.sessionManager.getBranch()));
}
