import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { MessageUpdateEvent } from "../../harness/session/events.ts";
import type { ChildEvent } from "../../harness/tools/subagent/process/protocol.ts";
import type { ChatMessage } from "../../protocol/messages.ts";
import type { AttachmentStore } from "../history/attachment-store.ts";

type ContentEvent = MessageUpdateEvent["assistantMessageEvent"];
type Block = AssistantMessage["content"][number];

type ChildChange = Extract<ChildEvent, { type: "message_update" }>["assistantMessageEvent"];

/** 子进程只传增量。主会话同时从 SDK 取签名、脱敏状态和工具参数。 */
export function streamBlock(event: ContentEvent | ChildChange, previous: Block | undefined): Block | undefined {
	const source = "partial" in event ? event.partial.content[event.contentIndex] : undefined;
	switch (event.type) {
		case "text_delta":
			return previous?.type === "text" ? { ...previous, text: previous.text + event.delta } : undefined;
		case "thinking_delta":
			return previous?.type === "thinking" ? { ...previous, thinking: previous.thinking + event.delta } : undefined;
		case "text_start":
		case "text_end": {
			const text = event.type === "text_end" ? event.content : "";
			if (!("partial" in event)) return { type: "text", text };
			if (source?.type !== "text") throw new Error("SDK 正文块无效。");
			return { ...source, text };
		}
		case "thinking_start":
		case "thinking_end": {
			const thinking = event.type === "thinking_end" ? event.content : "";
			if (!("partial" in event)) return { type: "thinking", thinking };
			if (source?.type !== "thinking") throw new Error("SDK 思考块无效。");
			return { ...source, thinking: event.type === "thinking_start" && source.redacted ? source.thinking : thinking };
		}
		case "toolcall_start":
		case "toolcall_delta":
			if (!("partial" in event)) return { type: "toolCall", id: event.id, name: event.toolName, arguments: {} };
			if (source?.type !== "toolCall") throw new Error("SDK 工具调用块无效。");
			return source;
		case "toolcall_end": return event.toolCall;
	}
}

/** partial 是共享活对象。正文按事件追加，只有观察者读取时才冻结元数据和变化的工具参数。 */
export class MessageStream {
	private message: AgentMessage | null = null;
	private pending = new Map<number, Block>();
	private projected: ChatMessage | null = null;

	constructor(private payloads: AttachmentStore) {}

	start(message: AgentMessage): void {
		this.end();
		this.message = message;
	}

	end(): void {
		this.message = this.projected = null;
		this.pending.clear();
	}

	update(event: ContentEvent): boolean {
		const index = event.contentIndex;
		const previous = this.pending.get(index) ?? (this.projected?.role === "assistant" ? this.projected.content[index] : undefined);
		const appendOnly = (event.type === "text_delta" || event.type === "thinking_delta") && this.pending.size === 0 && this.projected !== null;
		const block = streamBlock(event, previous);
		if (!block) throw new Error(event.type === "text_delta" ? "流式正文块不存在。" : "流式思考块不存在。");
		this.pending.set(index, block);
		this.message = event.partial;
		return appendOnly;
	}

	project(): ChatMessage | null {
		if (!this.message || this.projected && !this.pending.size) return this.projected;
		if (this.message.role !== "assistant") this.projected = structuredClone(this.payloads.message(this.message));
		else {
			const content = this.projected?.role === "assistant" ? [...this.projected.content] : [];
			for (const [index, block] of this.pending) content[index] = block.type === "toolCall" ? structuredClone(block) : block;
			const { content: _content, ...metadata } = this.message;
			this.projected = { ...structuredClone(metadata), content };
		}
		this.pending.clear();
		return this.projected;
	}
}
