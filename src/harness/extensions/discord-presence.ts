import type { CommandNotifications } from "../runtime/session/tool-context.ts";
import type { ExtensionAPI, ExtensionContext, MessageUpdateEvent, MessageEndEvent } from "@earendil-works/pi-coding-agent";
import type { WorkspaceSite } from "../workspace/site.ts";
import { DiscordPresenceService, type PresenceStartContext } from "../discord-presence/service.ts";

const COMMAND_NAME = "presence";
const COMMAND_DESCRIPTION = "Control Discord rich presence.";
const COMMAND_COMPLETIONS = ["on", "off", "status", "reload"] as const;

export default function discordPresenceExtension(pi: ExtensionAPI, site: WorkspaceSite): void {
	let service: DiscordPresenceService | undefined;
	function shutdown() {
		const previous = service;
		service = undefined;
		return previous?.shutdown();
	}
	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return shutdown();
		service ??= new DiscordPresenceService();
		return service.startSession(startContext(ctx, site));
	});
	pi.on("turn_start", () => service?.onTurnStart());
	pi.on("message_update", event => { if (service) presenceMessageUpdate(service, event); });
	pi.on("message_end", event => { if (service) presenceMessageEnd(service, event); });
	pi.on("tool_execution_start", (event) => service?.onToolStart(event.toolCallId, event.toolName, event.args));
	pi.on("tool_execution_end", (event) => service?.onToolEnd(event.toolCallId));
	pi.on("agent_settled", () => service?.onAgentSettled());
	pi.on("model_select", (event) => service?.onModelSelect(event.model));
	pi.on("session_info_changed", (event) => service?.onSessionName(event.name));
	pi.on("session_shutdown", shutdown);

	pi.registerCommand(COMMAND_NAME, presenceCommand(() => service, site));
}

export function presenceMessageUpdate(service: DiscordPresenceService, event: MessageUpdateEvent) {
	const streamEvent = event.assistantMessageEvent;
	if (
		streamEvent.type !== "toolcall_start"
		&& streamEvent.type !== "toolcall_delta"
		&& streamEvent.type !== "toolcall_end"
	) return;
	const call = streamEvent.type === "toolcall_end"
		? streamEvent.toolCall
		: streamEvent.partial.content[streamEvent.contentIndex];
	if (call?.type !== "toolCall") throw new Error("Discord presence received an invalid tool stream event.");
	service.onToolStream({
		messageKey: String(event.message.timestamp),
		contentIndex: streamEvent.contentIndex,
		call,
		...(streamEvent.type === "toolcall_delta"
			? { phase: "delta", delta: streamEvent.delta } as const
			: { phase: streamEvent.type === "toolcall_start" ? "start" : "end" } as const),
	});
}

export function presenceMessageEnd(service: DiscordPresenceService, event: MessageEndEvent) {
	if (
		event.message.role !== "assistant"
		|| (event.message.stopReason !== "error" && event.message.stopReason !== "aborted")
	) return;
	service.onMessageAbort(String(event.message.timestamp));
}

type PresenceContext = Pick<ExtensionContext, "cwd" | "model" | "sessionManager" | "isIdle" | "hasUI"> & CommandNotifications;
export function presenceCommand(getService: () => DiscordPresenceService | undefined, site: WorkspaceSite) {
	return {
		name: COMMAND_NAME,
		description: COMMAND_DESCRIPTION,
		getArgumentCompletions: (argumentPrefix: string) => {
			const prefix = argumentPrefix.trim().toLowerCase();
			const completions = [
				...COMMAND_COMPLETIONS,
				...(getService()?.profileNames() ?? []).map((profile) => `profile ${profile}`),
			];
			const matches = completions
				.filter((value) => value.startsWith(prefix))
				.map((value) => ({ label: value, value }));
			return matches.length === 0 ? null : matches;
		},
		async handler(args: string, ctx: PresenceContext) {
			const current = getService();
			if (!ctx.hasUI || !current) {
				ctx.ui.notify("/presence requires an interactive UI", "error");
				return;
			}
			const command = args.trim().toLowerCase();
			switch (command) {
				case "": case "status": break;
				case "on": await current.enable(startContext(ctx, site)); break;
				case "off": await current.disable(); break;
				case "reload": await current.reload(startContext(ctx, site)); break;
				default: {
					const profile = parseProfile(command);
					if (profile === undefined) {
						ctx.ui.notify("usage: /presence on|off|status|reload|profile <name>", "error");
						return;
					}
					current.selectProfile(profile);
				}
			}
			notifyStatus(ctx, current);
		},
	};
}

export function startContext(ctx: PresenceContext, site: WorkspaceSite): PresenceStartContext {
	const cwd = site.cwd(ctx);
	return {
		project: site.paths.basename(cwd) || cwd, configProject: site.configProject(ctx),
		model: ctx.model,
		sessionName: ctx.sessionManager.getSessionName(),
		idle: ctx.isIdle(),
	};
}

function parseProfile(command: string): string | undefined {
	return /^profile\s+([a-z][a-z0-9_-]{0,31})$/u.exec(command)?.[1];
}

function notifyStatus(ctx: CommandNotifications, service: DiscordPresenceService): void {
	const status = service.status();
	ctx.ui.notify(
		`Discord presence: ${status.enabled ? "on" : "off"}; profile=${status.profile ?? "unavailable"}; connection=${status.connection}`,
		"info",
	);
}
