import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { Container, Text, type TUI } from "@earendil-works/pi-tui";
import type { WorkspaceSession } from "../../harness/runtime/session/workspace-session.ts";
import type { AgentSessionEvent } from "../../harness/runtime/session/types.ts";
import { sessionEntryToContextMessages } from "../../harness/session/projection.ts";
import { AssistantMessageComponent } from "../components/assistant-message.ts";
import { UserMessageComponent } from "../components/user-message.ts";
import { ToolExecutionComponent } from "../components/tool-execution.ts";
import { userMessageText } from "./message-timestamp.ts";
import { toolRenderer } from "./tool-renderers.ts";
import { renderPruneEntry, syncPruneTuiState } from "./prune/index.ts";
import { renderSkillMessage } from "./skill-context/renderer.ts";
import { theme } from "../theme/theme.ts";
import { SKILL_CONTEXT_MESSAGE } from "../../harness/skill-context/types.ts";

export class Transcript extends Container {
	private tools = new Map<string, ToolExecutionComponent>();
	private active: AssistantMessageComponent | undefined;
	private replies: AssistantMessageComponent[] = [];
	private expanded = false;
	private hideThinking: boolean;

	constructor(private tui: TUI, private session: WorkspaceSession, private local: boolean) {
		super();
		this.hideThinking = !!session.settingsManager.getSettings().hideThinkingBlock;
		this.replay();
	}

	replay() {
		this.clear();
		this.tools.clear();
		this.replies = [];
		this.active = undefined;
		const manager = this.session.sessionManager;
		syncPruneTuiState(manager.getBranch());
		for (const entry of manager.buildContextEntries()) {
			if (entry.type === "custom") {
				const prune = renderPruneEntry(entry, theme);
				if (prune) this.addChild(prune);
			}
			for (const message of sessionEntryToContextMessages(entry)) this.message(message);
		}
	}

	toggleTools() {
		this.expanded = !this.expanded;
		for (const tool of this.tools.values()) tool.setExpanded(this.expanded);
	}

	toggleThinking() {
		this.hideThinking = !this.hideThinking;
		for (const reply of this.replies) reply.setHideThinkingBlock(this.hideThinking);
	}

	private tool(id: string, name: string, args: unknown) {
		const previous = this.tools.get(id);
		if (previous) { previous.updateArgs(args); return previous; }
		const tool = new ToolExecutionComponent(name, id, args, {}, toolRenderer(name, this.local), this.tui, this.session.cwd);
		tool.setExpanded(this.expanded);
		this.addChild(tool);
		this.tools.set(id, tool);
		return tool;
	}

	private message(message: AgentMessage, streaming = false) {
		switch (message.role) {
			case "user":
				this.addChild(new UserMessageComponent(userMessageText(message), undefined, 1, message.timestamp));
				break;
			case "assistant": {
				if (!this.active) {
					this.active = new AssistantMessageComponent(undefined, this.hideThinking);
					this.replies.push(this.active);
					this.addChild(this.active);
				}
				this.active.updateContent(message, streaming);
				for (const call of message.content) if (call.type === "toolCall") {
					const tool = this.tool(call.id, call.name, call.arguments);
					if (!streaming) tool.setArgsComplete();
				}
				if (!streaming) this.active = undefined;
				break;
			}
			case "toolResult":
				this.tools.get(message.toolCallId)?.updateResult(message);
				break;
			case "custom": {
				if (!message.display) break;
				const skill = message.customType === SKILL_CONTEXT_MESSAGE && renderSkillMessage(message, this.expanded, theme);
				this.addChild(skill || new Text(typeof message.content === "string" ? message.content : JSON.stringify(message.content), 1, 1));
				break;
			}
			case "bashExecution": this.addChild(new Text("$ " + message.command + "\n" + message.output, 1, 1)); break;
			case "compactionSummary": case "branchSummary": this.addChild(new Text(theme.fg("muted", message.summary), 1, 1)); break;
		}
	}

	event(event: AgentSessionEvent) {
		switch (event.type) {
			case "message_start": case "message_update":
				if (event.message.role !== "toolResult") this.message(event.message, true);
				break;
			case "message_end":
				if (event.message.role === "assistant" || event.message.role === "toolResult") this.message(event.message);
				break;
			case "tool_execution_start": this.tool(event.toolCallId, event.toolName, event.args).markExecutionStarted(); break;
			case "tool_execution_update": this.tools.get(event.toolCallId)?.updateResult({ ...event.partialResult, isError: false }, true); break;
			case "tool_execution_end": this.tools.get(event.toolCallId)?.updateResult({ ...event.result, isError: event.isError }); break;
			case "entry_appended": {
				if (event.entry.type === "custom") {
					const item = renderPruneEntry(event.entry, theme);
					if (item) { syncPruneTuiState(this.session.sessionManager.getBranch()); this.addChild(item); }
				}
				break;
			}
			case "compaction_end": if (event.result) this.replay(); break;
		}
	}
}
