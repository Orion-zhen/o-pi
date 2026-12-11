import type { ExtensionAPI, InputSource } from "@earendil-works/pi-coding-agent";
import { generateTitle } from "../auto-title/generate.ts";
import { SessionTitle, type TitlePresentation } from "../auto-title/session.ts";
import { recordModelUsage } from "../stats/background-usage.ts";

export default function autoTitle(pi: ExtensionAPI, options: TitlePresentation = {}) {
	let service: SessionTitle | undefined;
	let source: InputSource | undefined;
	pi.on("session_start", async (_event, ctx) => {
		service?.close();
		service = new SessionTitle({
			name: () => pi.getSessionName(), rename: name => pi.setSessionName(name),
			hasUserHistory: () => ctx.sessionManager.getEntries().some(entry => entry.type === "message" && entry.message.role === "user"),
			branchMessages: () => ctx.sessionManager.getBranch().flatMap(entry => entry.type === "message" ? [entry.message] : []),
			generate: (config, messages, signal) => generateTitle(config, messages, ctx, signal, message => recordModelUsage(pi, "auto_title", message)),
			warn: message => ctx.ui.notify(message, "warning"),
		}, options);
		await service.start();
	});
	pi.on("input", event => { source = event.source; });
	pi.on("before_agent_start", event => {
		service?.prepare(event.messageType === "user" && source !== "extension" ? event.prompt : undefined);
		source = undefined;
	});
	pi.on("message_start", ({ message }) => { if (message.role === "user") service?.userMessage(message.timestamp); });
	pi.on("session_info_changed", () => service?.rename());
	pi.on("session_shutdown", () => { service?.close(); source = undefined; });
}
