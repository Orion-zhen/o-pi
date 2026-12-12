import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { SessionStartEvent } from "./types.ts";
import { DiscordPresenceService } from "../../discord-presence/service.ts";
import { presenceCommand, presenceMessageEnd, presenceMessageUpdate, startContext } from "../../extensions/discord-presence.ts";
import { openPet } from "../../extensions/o-pet.ts";
import { pruneCommand } from "../../extensions/prune.ts";
import { speedCommand } from "../../extensions/codex-speed.ts";
import { usageCommand } from "../../extensions/usage.ts";
import { observeAttention, type Attention } from "../../notification/attention.ts";
import type { UsageService } from "../../usage/service.ts";
import type { UsageSnapshot } from "../../usage/types.ts";
import type { WorkspaceToolBindings } from "./workspace-tools.ts";
import type { WorkspaceSession } from "./workspace-session.ts";

export interface SessionPresentation {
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
	private readonly standardCommands;
	constructor(private session: WorkspaceSession, private tools: WorkspaceToolBindings, private presentation: SessionPresentation | undefined,
		private discover: (warn: (message: string) => void) => Promise<void>) {
		this.standardCommands = this.buildCommands();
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

	get commands() {
		return this.session.modelRuntime.hasNativeProvider("llama.cpp") ? [
			...this.standardCommands, { name: "llama", description: "Manage llama.cpp router models", handler: () => this.notify("/llama is available in interactive mode", "warning") },
		] : this.standardCommands;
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
		await this.discover(message => this.notify(message, "warning"));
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
