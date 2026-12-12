import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { SessionManager } from "../../../harness/session/history/manager.ts";
import { summarizeSessionUsage } from "../../../harness/observability/stats/usage.ts";
import { NESTED_MUTATION_ENTRY } from "../../../harness/session/history/nested-mutation.ts";
import { GuiHistory } from "../../shared/projection/history.ts";
import { GuiLiveTools } from "./live-tools.ts";
import type { GuiPayloads } from "../../shared/projection/payloads.ts";
import { GuiStream } from "./stream.ts";

/** 流式正文和工具进度来自代理事件，已完成的消息只从会话树投影。 */
export class GuiTranscript {
	private history: GuiHistory;
	private tools: GuiLiveTools;
	private stream: GuiStream;
	constructor(private manager: SessionManager, payloads: GuiPayloads) {
		this.history = new GuiHistory(payloads);
		this.tools = new GuiLiveTools(payloads);
		this.stream = new GuiStream(payloads);
	}

	get liveToolCount() { return this.tools.size; }

	accept(event: AgentEvent) {
		switch (event.type) {
			case "message_start": this.stream.start(event.message); break;
			case "message_end":
				this.stream.end();
				if (event.message.role === "toolResult") this.tools.settle(event.message.toolCallId);
				break;
			case "message_update": {
				const update = event.assistantMessageEvent;
				if (!("contentIndex" in update)) throw new Error("message_update 缺少内容块。");
				return this.stream.update(update);
			}
			case "tool_execution_start":
			case "tool_execution_update":
			case "tool_execution_end": {
				const mutation = this.tools.accept(event);
				if (mutation) this.manager.appendCustomEntry(NESTED_MUTATION_ENTRY, mutation);
				break;
			}
		}
	}

	streamEvent(appendOnly: boolean) {
		return { type: "stream" as const, sessionId: this.manager.getSessionId(), value: this.stream.project(), appendOnly };
	}

	snapshot() {
		const { usage } = summarizeSessionUsage(this.manager.getEntries());
		return {
			sessionId: this.manager.getSessionId(), leafId: this.manager.getLeafId(), name: this.manager.getSessionName() ?? "未命名会话",
			...this.history.project(this.manager), liveTools: this.tools.project(), streamingMessage: this.stream.project(),
			stats: { tokens: usage.totalObservedTokens, cost: usage.costUsd ?? 0, costFromProvider: usage.costFromProvider === true },
		};
	}
}
