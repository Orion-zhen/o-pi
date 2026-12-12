import { SessionManager } from "../../../harness/session/history/manager.ts";
import path from "node:path";
import { statSync } from "node:fs";
import type { ChildEvent } from "../../../harness/tools/subagent/process/protocol.ts";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { subagentSessionFile } from "../../../harness/tools/subagent/session-file.ts";
import type { ObserveSubagent } from "../../../harness/tools/subagent/types.ts";
import type { GuiMessage } from "../../shared/messages/types.ts";
import type { GuiQueryResults } from "../../shared/protocol/queries.ts";
import { projectBranchMessages } from "../../shared/projection/history.ts";
import { GuiLiveTools } from "./live-tools.ts";
import type { GuiPayloads } from "../../shared/projection/payloads.ts";

type Page = GuiQueryResults["subagentTranscript"];

/** 只在本次运行期间接收 stdout。父会话的快照不包含子会话正文。 */
class LiveTranscript {
	readonly messages: GuiMessage[] = [];
	private partial: AssistantMessage | null = null;
	private tools: GuiLiveTools;
	constructor(private payloads: GuiPayloads) { this.tools = new GuiLiveTools(payloads); }
	accept(event: ChildEvent) {
		switch (event.type) {
			case "message_start": this.partial = event.message.role === "assistant" ? event.message : null; break;
			case "message_end": {
				this.partial = null;
				const message = this.payloads.message(event.message);
				if (message.role === "toolResult") {
					if (message.nestedCalls) {
						message.nestedCalls = { ...message.nestedCalls, calls: message.nestedCalls.calls.map(call => {
							const output = this.tools.retainNestedOutput(call.id);
							return output ? { ...call, output } : call;
						}) };
					}
					this.tools.settle(message.toolCallId);
					this.payloads.releaseResult(message.toolCallId);
				}
				this.messages.push(message);
				break;
			}
			case "tool_execution_start": case "tool_execution_update": case "tool_execution_end": this.tools.accept(event); break;
			case "message_update": {
				const message = this.partial;
				const e = event.assistantMessageEvent;
				if (!message) break;
				message.usage = event.usage;
				const blocks = message.content;
				switch (e.type) {
					case "text_start": blocks[e.contentIndex] = { type: "text", text: "" }; break;
					case "text_delta": {
						const block = blocks[e.contentIndex];
						if (block?.type === "text") block.text += e.delta;
						break;
					}
					case "text_end": blocks[e.contentIndex] = { type: "text", text: e.content }; break;
					case "thinking_start": blocks[e.contentIndex] = { type: "thinking", thinking: "" }; break;
					case "thinking_delta": {
						const block = blocks[e.contentIndex];
						if (block?.type === "thinking") block.thinking += e.delta;
						break;
					}
					case "thinking_end": blocks[e.contentIndex] = { type: "thinking", thinking: e.content }; break;
					case "toolcall_start": blocks[e.contentIndex] = { type: "toolCall", id: e.id, name: e.toolName, arguments: {} }; break;
					case "toolcall_end": blocks[e.contentIndex] = e.toolCall; break;
				}
			}
		}
	}
	close() { this.tools.settle(); }
	page(offset: number): Page {
		return { messages: this.messages.slice(offset), streamingMessage: structuredClone(this.partial), liveTools: this.tools.project(), live: true };
	}
}

export class GuiSubagentRuns {
	private live = new Map<string, LiveTranscript>();
	private history = new Map<string, GuiMessage[]>();
	constructor(private sessionStorageKey: () => string, private payloads: GuiPayloads) {}
	observe: ObserveSubagent = id => {
		const run = new LiveTranscript(this.payloads.child());
		this.live.set(id, run);
		return { event: e => run.accept(e), close: () => { run.close(); this.live.delete(id); } };
	};
	read(id: string, offset: number): Page {
		const run = this.live.get(id);
		if (run) return run.page(offset);
		const file = subagentSessionFile(this.sessionStorageKey(), id);
		if (!statSync(file, { throwIfNoEntry: false })?.size) {
			this.history.delete(id);
			throw new Error("没有已保存的子会话记录。");
		}
		let messages = this.history.get(id);
		if (!messages) {
			const manager = SessionManager.open(file, path.dirname(file));
			messages = projectBranchMessages(manager.getBranch(), this.payloads.child());
			this.history.set(id, messages);
		}
		// 历史是最终权威记录，不沿用可能在取消时中断的流式消息序号。
		return { messages, streamingMessage: null, liveTools: [], live: false };
	}
}
