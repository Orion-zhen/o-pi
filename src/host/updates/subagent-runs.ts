import { contextUsage } from "../../harness/context/budget.ts";
import type { WorkspaceModels } from "../../harness/models/workspace-models.ts";
import { SessionManager } from "../../harness/session/history/manager.ts";
import { readCheckpoint } from "../../harness/session/turn/pause.ts";
import path from "node:path";
import { statSync } from "node:fs";
import type { ChildEvent } from "../../harness/tools/subagent/process/protocol.ts";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { subagentSessionFile } from "../../harness/tools/subagent/session-file.ts";
import type { ObserveSubagent } from "../../harness/tools/subagent/types.ts";
import type { ChatMessage } from "../../protocol/messages.ts";
import type { ClientQueryResults } from "../../protocol/queries.ts";
import { projectBranchMessages } from "../history/projection.ts";
import { streamBlock } from "./message-stream.ts";
import { LiveTools } from "./live-tools.ts";
import type { AttachmentStore } from "../history/attachment-store.ts";

type Page = ClientQueryResults["subagentTranscript"];

/** 只在本次运行期间接收 stdout。父会话的快照不包含子会话正文。 */
class LiveTranscript {
	readonly messages: ChatMessage[] = [];
	private partial: AssistantMessage | null = null;
	private context: Page["context"] = null;
	private tools: LiveTools;
	constructor(private payloads: AttachmentStore) { this.tools = new LiveTools(payloads); }
	accept(event: ChildEvent) {
		switch (event.type) {
			case "context": this.context = event.context; break;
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
		return { context: this.context, messages: this.messages.slice(offset), streamingMessage: structuredClone(this.partial), liveTools: this.tools.project(), live: true };
	}
}

export class SubagentRuns {
	private live = new Map<string, LiveTranscript>();
	private history = new Map<string, Page>();
	constructor(private sessionStorageKey: () => string, private payloads: AttachmentStore) {}
	observe: ObserveSubagent = (id, checkpointId) => {
		const payloads = this.payloads.child();
		const run = new LiveTranscript(payloads);
		if (checkpointId) {
			const file = subagentSessionFile(this.sessionStorageKey(), id);
			const manager = SessionManager.open(file, path.dirname(file));
			const plan = readCheckpoint(manager);
			if (plan?.id === checkpointId) {
				const branch = manager.getBranch().filter(entry => plan.kind !== "tools" || !plan.replacements.has(entry.id));
				run.messages.push(...projectBranchMessages(branch, payloads));
			}
		}
		this.history.delete(id);
		this.live.set(id, run);
		return { event: e => run.accept(e), close: () => { run.close(); this.live.delete(id); } };
	};
	read(id: string, offset: number, models?: WorkspaceModels): Page {
		const run = this.live.get(id);
		if (run) return run.page(offset);
		const file = subagentSessionFile(this.sessionStorageKey(), id);
		if (!statSync(file, { throwIfNoEntry: false })?.size) {
			this.history.delete(id);
			throw new Error("没有已保存的子会话记录。");
		}
		const cached = this.history.get(id);
		if (cached) return cached;
		const projection = SessionManager.open(file, path.dirname(file)).buildSessionProjection();
		const { model } = projection;
		const capacity = model && models?.getModel(model.provider, model.modelId)?.contextWindow;
		const context = capacity ? contextUsage(projection, capacity) : null;
		// 历史是最终权威记录，不沿用可能在取消时中断的流式消息序号。
		const messages = projectBranchMessages(projection.branch, this.payloads.child());
		const page = { context, messages, streamingMessage: null, liveTools: [], live: false };
		this.history.set(id, page);
		return page;
	}
}
