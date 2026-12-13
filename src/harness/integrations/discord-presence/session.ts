import type { MessageUpdateEvent, MessageEndEvent } from "../../session/events.ts";
import type { CommandNotifications } from "../../session/tools/context.ts";
import type { WorkspaceSite } from "../../workspace/site.ts";
import { DiscordPresenceService, type PresenceStartContext } from "./service.ts";

const COMMAND_COMPLETIONS = ["on", "off", "status", "reload"] as const;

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

interface PresenceSession {
	cwd: string;
	model: PresenceStartContext["model"];
	isIdle: boolean;
	sessionName: string | undefined;
}

export function presenceCommand(current: DiscordPresenceService, session: PresenceSession, site: WorkspaceSite) {
	return {
		name: "presence",
		description: "Control Discord rich presence.",
		getArgumentCompletions: (argumentPrefix: string) => {
			const prefix = argumentPrefix.trim().toLowerCase();
			const completions = [
				...COMMAND_COMPLETIONS,
				...current.profileNames().map((profile) => `profile ${profile}`),
			];
			return completions
				.filter((value) => value.startsWith(prefix))
				.map((value) => ({ label: value, value }));
		},
		async handler(args: string, ctx: CommandNotifications) {
			const command = args.trim().toLowerCase();
			switch (command) {
				case "": case "status": break;
				case "on": await current.enable(startContext(session, site)); break;
				case "off": await current.disable(); break;
				case "reload": await current.reload(startContext(session, site)); break;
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

export function startContext(ctx: PresenceSession, site: WorkspaceSite): PresenceStartContext {
	const cwd = site.cwd(ctx);
	return {
		project: site.paths.basename(cwd) || cwd, configProject: site.configProject(ctx),
		model: ctx.model,
		sessionName: ctx.sessionName,
		idle: ctx.isIdle,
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
