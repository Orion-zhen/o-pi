import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { SessionConfig } from "./options.ts";
import type { SessionStartEvent } from "./events.ts";
import { DiscordPresenceService } from "../integrations/discord-presence/service.ts";
import { presenceCommand, presenceMessageEnd, presenceMessageUpdate, startContext } from "../integrations/discord-presence/session.ts";
import { openPet } from "../integrations/o-pet/session.ts";
import { userPromptPaths } from "../context/templates/discovery.ts";
import { pruneCommand } from "../context/prune/command.ts";
import { speedCommand } from "../models/codex-speed/command.ts";
import { usageCommand } from "../models/usage/command.ts";
import { observeAttention } from "../integrations/attention.ts";
import type { ApprovalStatusEvent } from "../tools/approval/events.ts";
import type { WorkspaceSession } from "./workspace-session.ts";

/** 内置服务直接观察会话，不参与请求修改或工具注册。 */
export class SessionBindings {
	readonly presence: DiscordPresenceService | undefined;
	private pet: ReturnType<typeof openPet>;
	private attention: ReturnType<typeof observeAttention> | undefined;
	private turn = 0;
	readonly commands;
	constructor(private session: WorkspaceSession, private config: SessionConfig) {
		const { host, workspace } = config;
		if (host.kind === "subagent") {
			this.commands = [] as const;
			return;
		}
		this.presence = new DiscordPresenceService();
		this.attention = observeAttention(session.sessionManager, host.attention, () => session.settingsManager.notices);
		const port = {
			appendEntry: (type: string, data: unknown) => session.appendEntry(type, data),
			getActiveTools: () => session.loadout.getActiveToolNames(),
			getAllTools: () => session.loadout.getAllTools(),
		};
		this.commands = [
			pruneCommand(port), speedCommand(session), presenceCommand(this.presence, workspace.site),
			usageCommand(host.usageService, (_, result) => host.usage(result)),
		];
	}

	approval(event: ApprovalStatusEvent) {
		if (event.type === "requested") this.attention?.approval(event.toolName);
		this.pet?.approval(event);
	}

	context(signal = this.session.agent.signal) {
		const s = this.session;
		return { ...s.tools.context(signal), sessionManager: s.sessionManager, modelRegistry: {
			getProviderAuth: (provider: string) => s.modelRuntime.getAuth(provider),
		}, waitForIdle: () => s.waitForIdle(), isIdle: () => s.isIdle, getSystemPrompt: () => s.systemPrompt };
	}

	async start(event: SessionStartEvent) {
		const s = this.session;
		await s.mcp.start();
		await s.tools.start(event);
		const { host, workspace } = this.config;
		if (this.presence) {
			this.pet = openPet(s.sessionId);
			try { await this.presence.startSession(startContext(this.context(), workspace.site)); }
			catch (error) { this.notify(`Discord presence: ${error}`, "error"); }
		}
		s.restoreThinking();
		const { resources, settingsManager } = s;
		for (const path of userPromptPaths()) resources.extend("prompts", path, "user");
		if (settingsManager.isProjectTrusted()) await workspace.discoverProjectResources(s.cwd, resources);
		const warnings = settingsManager.notices.resources
			? [...resources.diagnostics.map(item => `${item.path}: ${item.message}`), ...resources.conflictWarnings()] : [];
		if (host.kind === "interactive") host.resourceWarnings(warnings);
		else for (const warning of warnings) this.notify(warning, "warning");
		try { await s.title?.start(); } catch (error) { this.notify(`Auto-title: ${error}`, "warning"); }
	}

	notify(message: string, level: "warning" | "error") { this.config.host.ui.notify(message, level); }

	async forward(event: AgentEvent) {
		if (event.type === "agent_start") this.turn = 0;
		await this.session.tools.observe(event, this.turn);
		if (event.type === "turn_end") this.turn++;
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
		try { await this.presence?.shutdown(); } finally { await this.session.tools.close(reason); }
	}
}
