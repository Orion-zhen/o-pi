import type { AgentSessionEvent } from "../../harness/session/events.ts";
import type { SessionSnapshot } from "../../protocol/session-snapshot.ts";
import type { SessionManager } from "../../harness/session/history/manager.ts";
import { emptyTotals, type Pricing, summarizeSessionUsage } from "../../harness/observability/stats/usage.ts";
import { TranscriptHistory } from "../history/projection.ts";
import { LiveTools } from "./live-tools.ts";
import type { AttachmentStore } from "../history/attachment-store.ts";
import { MessageStream } from "./message-stream.ts";

/** 流式正文和工具进度来自代理事件，已完成的消息只从会话树投影。 */
export class SessionTranscript {
	private history: TranscriptHistory;
	private tools: LiveTools;
	private stream: MessageStream;
	private stats: SessionSnapshot["stats"] = emptyTotals();
	constructor(private manager: SessionManager, payloads: AttachmentStore, models: Pricing) {
		this.history = new TranscriptHistory(payloads, entries => {
			const { usage, cache } = summarizeSessionUsage(entries, models);
			this.stats = { ...usage, ...(cache.latestHitRate !== undefined && { latestHitRate: cache.latestHitRate }) };
		});
		this.tools = new LiveTools(payloads);
		this.stream = new MessageStream(payloads);
	}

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
		const history = this.history.project(this.manager);
		return {
			sessionId: this.manager.getSessionId(), leafId: this.manager.getLeafId(), name: this.manager.getSessionName() ?? "未命名会话",
			...history, stats: this.stats, liveTools: this.tools.project(), streamingMessage: this.stream.project(),
		};
	}
}
