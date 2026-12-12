import type { AgentSessionEvent } from "../../../session/events.ts";
import type { SessionManager } from "../../../session/history/manager.ts";
import { summarizeSessionUsage } from "../../../observability/stats/usage.ts";
import { SessionHistory } from "../../presentation/projection/history.ts";
import { LiveTools } from "./live-tools.ts";
import type { MessagePayloads } from "../../presentation/projection/payloads.ts";
import { MessageStream } from "./stream.ts";

/** 流式正文和工具进度来自代理事件，已完成的消息只从会话树投影。 */
export class SessionTranscript {
	private history: SessionHistory;
	private tools: LiveTools;
	private stream: MessageStream;
	constructor(private manager: SessionManager, payloads: MessagePayloads) {
		this.history = new SessionHistory(payloads);
		this.tools = new LiveTools(payloads);
		this.stream = new MessageStream(payloads);
	}

	get liveToolCount() { return this.tools.size; }

	accept(event: AgentSessionEvent) {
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
			case "tool_execution_end": this.tools.accept(event); break;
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
