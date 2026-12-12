import { SessionManager } from "../../../session/history/manager.ts";
import path from "node:path";
import { statSync } from "node:fs";
import type { ChildEvent } from "../../../tools/subagent/process/protocol.ts";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { subagentSessionFile } from "../../../tools/subagent/session-file.ts";
import type { ObserveSubagent } from "../../../tools/subagent/types.ts";
import type { ChatMessage } from "../../presentation/messages/types.ts";
import type { ClientQueryResults } from "../../presentation/protocol/queries.ts";
import { projectBranchMessages } from "../../presentation/projection/history.ts";
import { streamBlock } from "./stream.ts";
import { LiveTools } from "./live-tools.ts";
import type { MessagePayloads } from "../../presentation/projection/payloads.ts";

type Page = ClientQueryResults["subagentTranscript"];

/** 只在本次运行期间接收 stdout。父会话的快照不包含子会话正文。 */
class LiveTranscript {
	readonly messages: ChatMessage[] = [];
	private partial: AssistantMessage | null = null;
	private tools: LiveTools;
	constructor(private payloads: MessagePayloads) { this.tools = new LiveTools(payloads); }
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
				if (!this.partial) return;
				const change = event.assistantMessageEvent;
				const { content } = this.partial;
				this.partial.usage = event.usage;
				const block = streamBlock(change, content[change.contentIndex]);
				if (block) content[change.contentIndex] = block;
			}
		}
	}
	close() { this.tools.settle(); }
	page(offset: number): Page {
		return { messages: this.messages.slice(offset), streamingMessage: structuredClone(this.partial), liveTools: this.tools.project(), live: true };
	}
}

export class SubagentRuns {
	private live = new Map<string, LiveTranscript>();
	private history = new Map<string, ChatMessage[]>();
	constructor(private sessionStorageKey: () => string, private payloads: MessagePayloads) {}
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
