import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { SessionConfig } from "./options.ts";
import type { SessionStartEvent } from "./events.ts";
import { DiscordPresenceService } from "../integrations/discord-presence/service.ts";
import { presenceCommand, presenceMessageEnd, presenceMessageUpdate, startContext } from "../integrations/discord-presence/session.ts";
import { openPet } from "../integrations/o-pet/session.ts";
import { pruneCommand } from "../context/prune/command.ts";
import { speedCommand } from "../models/codex-speed/command.ts";
import { usageCommand } from "../models/usage/command.ts";
import { observeAttention, type Attention } from "../integrations/attention.ts";
import type { UsageService } from "../models/usage/service.ts";
import type { UsageSnapshot } from "../models/usage/types.ts";
import type { WorkspaceToolBindings } from "./tools/execution.ts";
import type { WorkspaceSession } from "./workspace-session.ts";

export interface SessionPresentation {
	resourceWarnings(warnings: string[]): void;
	attention(value: Attention): void;
	usage(value: UsageSnapshot | "aborted"): void;
	usageService: UsageService;
}

/** 内置服务直接观察会话，不参与请求修改或工具注册。 */
export class SessionBindings {
	readonly presence = new DiscordPresenceService();
	private pet: ReturnType<typeof openPet>;
	private attention: ReturnType<typeof observeAttention> | undefined;
	private turn = 0;
	readonly commands;
	constructor(private session: WorkspaceSession, private tools: WorkspaceToolBindings, private presentation: SessionPresentation | undefined,
		private discover: SessionConfig["discoverResources"]) {
		this.commands = this.buildCommands();
	}

	context(signal = this.session.agent.signal) {
		const s = this.session;
		return { ...s.tools.context(signal), sessionManager: s.sessionManager, modelRegistry: {
			getProviderAuth: (provider: string) => s.modelRuntime.getAuth(provider),
		}, waitForIdle: () => s.waitForIdle(), isIdle: () => s.isIdle, getSystemPrompt: () => s.systemPrompt };
	}

	private buildCommands() {
		const { presentation } = this;
		if (!presentation) return [];
		const s = this.session;
		const port = { appendEntry: (type: string, data: unknown) => s.appendEntry(type, data), getActiveTools: () => s.loadout.getActiveToolNames(), getAllTools: () => s.loadout.getAllTools(), events: this.tools.events };
		return [
			pruneCommand(port), speedCommand(port), presenceCommand(() => this.presence, this.tools.workspace.site),
			usageCommand(presentation.usageService, (_, result) => presentation.usage(result)),
		];
	}

	async start(event: SessionStartEvent) {
		const s = this.session;
		await s.mcp.start();
		await s.tools.start(event);
		if (this.presentation) {
			this.attention = observeAttention(s.sessionManager, this.tools.events, this.presentation.attention);
			this.pet = openPet(s.sessionId, this.tools.events);
			try { await this.presence.startSession(startContext(this.context(), this.tools.workspace.site)); }
			catch (error) { this.notify(`Discord presence: ${error}`, "error"); }
		}
		s.restoreThinking();
		const warnings = await this.discover();
		if (this.presentation) this.presentation.resourceWarnings(warnings);
		else for (const warning of warnings) this.notify(warning, "warning");
		try { await s.title.start(); } catch (error) { this.notify(`Auto-title: ${error}`, "warning"); }
	}

	notify(message: string, level: "warning" | "error") { this.tools.presentation.ui.notify(message, level); }

	async forward(event: AgentEvent) {
		if (event.type === "agent_start") this.turn = 0;
		await this.session.tools.observe(event, this.turn);
		switch (event.type) {
			case "agent_start": this.pet?.agent_start(); break;
			case "turn_start": this.pet?.turn_start(); this.presence.onTurnStart(); break;
			case "turn_end": this.turn++; break;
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
		this.presence.onAgentSettled();
	}

	async close(reason: "reload" | "quit") {
		this.attention?.close();
		this.pet?.close();
		try { await this.presence.shutdown(); } finally { await this.session.tools.close(reason); }
	}
}
