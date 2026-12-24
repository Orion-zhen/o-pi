import type { WorkspaceCommand } from "./tools/execution.ts";
import type { SessionHost } from "./options.ts";
import type { WorkspaceSite } from "../workspace/site.ts";
import type { AgentLoopEvent } from "./events.ts";
import { DiscordPresenceService } from "../integrations/discord-presence/service.ts";
import { presenceCommand, presenceMessageEnd, presenceMessageUpdate } from "../integrations/discord-presence/session.ts";
import { openPet } from "../integrations/o-pet/session.ts";
import { packaging } from "../platform/installation.ts";
import { pruneCommand } from "../context/prune/command.ts";
import { observeAttention } from "../integrations/attention.ts";
import type { ApprovalStatusEvent } from "../tools/approval/events.ts";
import type { WorkspaceSession } from "./workspace-session.ts";

/** 内置服务直接观察会话，不参与请求修改或工具注册。 */
export class SessionBindings {
	readonly presence: DiscordPresenceService | undefined;
	private pet: ReturnType<typeof openPet>;
	private attention: ReturnType<typeof observeAttention> | undefined;
	private readonly services: WorkspaceCommand[] = [];
	constructor(private session: WorkspaceSession, private host: SessionHost, site: WorkspaceSite) {
		if (host.kind === "subagent") return;
		if (packaging !== "embedded") this.presence = new DiscordPresenceService(session, site);
		this.attention = observeAttention(session.sessionManager, host.attention, () => session.settingsManager.notices);
		this.services = [
			pruneCommand(session),
			...(this.presence ? [presenceCommand(this.presence)] : []),
			{ name: "compact", description: "压缩上下文", async handler(args: string) {
				await session.recovery.compact(args.trim() || undefined);
			} },
		];
	}

	approval(event: ApprovalStatusEvent) {
		if (event.type === "requested") this.attention?.approval(event.toolName);
		this.pet?.approval(event);
	}

	get commands(): WorkspaceCommand[] {
		const { mcp, tools } = this.session;
		return [...(mcp.current ? [mcp.current.command] : []), ...tools.commands, ...this.services];
	}

	async start() {
		if (!this.presence) return;
		this.pet = openPet(this.session.sessionId);
		try { await this.presence.reload(); }
		catch (error) { this.notify(`Discord presence: ${error}`, "error"); }
	}

	notify(message: string, level: "warning" | "error") { this.host.ui.notify(message, level); }

	async forward(event: AgentLoopEvent) {
		await this.session.tools.observe(event);
		if (!this.presence) return;
		switch (event.type) {
			case "agent_start": this.pet?.agent_start(); break;
			case "turn_start": this.pet?.turn_start(); this.presence.onTurnStart(); break;
			case "message_update": this.pet?.message_update(event); presenceMessageUpdate(this.presence, event); break;
			case "message_end": this.pet?.message_end(event); presenceMessageEnd(this.presence, event); break;
			case "tool_execution_start": this.pet?.tool_execution_start(event); this.presence.onToolStart(event.toolCallId, event.toolName, event.args); break;
			case "tool_execution_update": this.pet?.tool_execution_update(event); break;
			case "tool_execution_end": this.pet?.tool_execution_end(event); this.presence.onToolEnd(event.toolCallId); break;
		}
	}

	settled(aborted: boolean) {
		this.attention?.settled(aborted);
		this.pet?.agent_settled({ type: "agent_settled", aborted });
		this.presence?.onAgentSettled();
	}

	async close(reason: "reload" | "quit") {
		this.pet?.close();
		if (reason === "quit") await this.presence?.shutdown();
	}
}
