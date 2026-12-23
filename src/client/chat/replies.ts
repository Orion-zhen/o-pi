import type { AssistantMessage } from "@earendil-works/pi-ai";
import { getAssistantPerformance } from "../../harness/observability/message-performance/types.ts";
import { isRecord } from "../../harness/platform/record.ts";
import type { ChatMessage, ToolState } from "../../protocol/messages.ts";
import { modelIndex, modelKey } from "../model-catalog.ts";
import { summarizeActivity } from "./activity-summary.ts";
import { idleTranscript, isHiddenCustom, isReplyBoundary, type TranscriptItem, type TranscriptSource } from "./items.ts";
import { replyMetrics } from "./reply-metrics.ts";
import { toolActivities } from "./tool-activity.ts";

type ReplyState = "paused" | "running" | "completed" | "continued" | "stopped" | "failed" | "incomplete";
export interface TranscriptReply {
	kind: "reply";
	key: string;
	messageIndices: number[];
	lastAssistant: { index: number; model: string; timestamp: number } | undefined;
	metrics: ReturnType<typeof replyMetrics>;
	state: ReplyState;
	pausing: boolean;
	retrying: boolean;
	compacting: TranscriptSource["compacting"];
	items: TranscriptItem[];
	process: ReturnType<typeof summarizeActivity>;
	lastAnswer: Extract<TranscriptItem, { kind: "text" }> | undefined;
	error: string | undefined;
}
export type TranscriptRow = Extract<TranscriptItem, { kind: "message" }> | TranscriptReply;
type LiveTranscript = Omit<TranscriptSource, "messages" | "models">;
interface ReplyGroup {
	key: string;
	parts: { index: number; message: Extract<ChatMessage, { role: "assistant" | "toolResult" | "custom" }> }[];
}

/** 边界消息只属于下一组，上一组仅用它判断是否接续。流式更新只重建尾组。 */
export function prepareTranscript(messages: ChatMessage[], models: TranscriptSource["models"]) {
	const catalog = modelIndex(models);
	const offset = Math.max(0, messages.findLastIndex(isReplyBoundary));
	const history = offset ? transcriptReplies(messages.slice(0, offset), 0, catalog, idleTranscript, messages[offset]) : [];
	const tail = messages.slice(offset);
	return (live: LiveTranscript) => {
		const current = live.streamingMessage ? [...tail, live.streamingMessage] : tail;
		return history.concat(transcriptReplies(current, offset, catalog, live));
	};
}

function transcriptReplies(messages: ChatMessage[], offset: number, catalog: ReturnType<typeof modelIndex>, live: LiveTranscript, next?: ChatMessage) {
	const rows: TranscriptRow[] = [];
	const activity = toolActivities(messages, live.liveTools);
	let group: ReplyGroup | undefined;
	function flush(boundary?: ChatMessage) {
		if (!group) return;
		const reply = projectReply(group, boundary, boundary ? idleTranscript : live, catalog, activity);
		if (reply) rows.push(reply);
		group = undefined;
	}
	for (const [i, message] of messages.entries()) {
		if (message.role === "system") continue;
		const index = offset + i;
		if (isHiddenCustom(message) && !group) continue;
		if (isReplyBoundary(message) || message.role === "custom" && !group) {
			flush(message);
			rows.push({ key: `message:${index}:${message.timestamp}`, kind: "message", messageIndex: index, message });
			if (message.role === "user") group = { key: `reply:user:${index}:${message.timestamp}`, parts: [] };
			continue;
		}
		group ??= { key: `reply:history:${index}:${message.timestamp}`, parts: [] };
		group.parts.push({ index, message });
	}
	flush(next);
	return rows;
}

function projectReply({ key, parts }: ReplyGroup, next: ChatMessage | undefined, live: LiveTranscript,
	catalog: ReturnType<typeof modelIndex>, activity: ReturnType<typeof toolActivities>): TranscriptReply | undefined {
	const assistants = parts.flatMap(({ message }) => message.role === "assistant" ? [message] : []);
	const last = assistants.at(-1);
	const { retrying, pausing, compacting } = live;
	const active = live.streaming || !!compacting;
	const error = active ? undefined : last?.errorMessage;
	const answer = last && !retrying ? answerBlocks(last) : undefined;
	const items: TranscriptItem[] = [];
	const lastTools: ToolState[] = [];
	let lastAssistant: TranscriptReply["lastAssistant"];
	let lastAnswer: TranscriptReply["lastAnswer"];
	for (const { index: messageIndex, message } of parts) {
		if (message.role === "toolResult" || isHiddenCustom(message)) continue;
		const id = `message:${messageIndex}:${message.timestamp}`;
		if (message.role === "custom") {
			items.push({ key: id, kind: "message", messageIndex, message });
			continue;
		}
		const streaming = message === live.streamingMessage;
		const final = message === last;
		const requested = catalog.get(modelKey({ provider: message.provider, id: message.model }))?.name ?? message.model;
		const model = message.responseModel && message.responseModel !== message.model ? `${requested} → ${message.responseModel}` : requested;
		if (final) lastAssistant = { index: messageIndex, model, timestamp: message.timestamp };
		const bodyTps = getAssistantPerformance(message)?.bodyTps;
		for (const [index, block] of message.content.entries()) {
			const blockKey = `${id}:${index}`;
			if (block.type === "toolCall") {
				const idle = message.stopReason === "aborted" ? "stopped" : streaming ? "preparing"
					: live.streaming && final ? "pending" : "unavailable";
				const call = activity(block, idle);
				items.push({ key: `tool:${block.id}`, kind: "tool", messageIndex, ...call });
				if (final) lastTools.push(call.tool.state);
			} else if (block.type === "thinking") {
				if (!block.thinking || block.redacted) continue;
				items.push({ key: blockKey, messageIndex, kind: "thinking", text: block.thinking, active: streaming && index === message.content.length - 1 });
			} else if (block.text.trim()) {
				const item: TranscriptItem = { key: blockKey, messageIndex, kind: "text", message, model, text: block.text,
					answer: final && !!answer?.(index), active: streaming, speed: bodyTps?.[index] ?? null };
				items.push(item);
				if (item.answer) lastAnswer = item;
			}
		}
		if (message.errorMessage && (!final || active)) {
			items.push({ key: `${id}:error`, messageIndex, kind: "error", text: message.errorMessage });
		}
	}
	if (!items.length && !last && !active) return;

	function state(): ReplyState {
		if (active) return "running";
		if (live.canResume) return "paused";
		if (!last) return "incomplete";
		if (last.stopReason === "aborted") return "stopped";
		if (last.stopReason === "error") return "failed";
		if (last.stopReason === "stop" && lastAnswer) return "completed";
		if (lastTools.includes("paused")) return "paused";
		if (next?.role !== "user" || error || !last.content.length) return "incomplete";
		if (last.stopReason !== "stop" && last.stopReason !== "toolUse" && last.stopReason !== "deferred") return "incomplete";
		return lastTools.every(state => state === "completed" || state === "failed") ? "continued" : "incomplete";
	}
	return { kind: "reply", key, messageIndices: parts.map(part => part.index), lastAssistant, metrics: replyMetrics(assistants),
		state: state(), retrying, pausing, compacting,
		items, lastAnswer, error, process: summarizeActivity(items) };
}

function answerBlocks(message: AssistantMessage) {
	if (message.stopReason === "toolUse" || message.stopReason === "deferred" || message.content.some(block => block.type === "toolCall")) return;
	// 有阶段标记时只认 final_answer，否则保留最后一条模型消息尾部连续的正文。
	const phases = message.content.map(block => block.type === "text" ? textPhase(block.textSignature) : "thinking");
	if (phases.includes("final_answer")) return (index: number) => phases[index] === "final_answer";
	const boundary = phases.findLastIndex(phase => phase === "thinking" || phase === "commentary");
	return (index: number) => index > boundary;
}

function textPhase(signature: string | undefined): "commentary" | "final_answer" | undefined {
	// SDK 的旧会话使用普通字符串签名，Responses 新会话使用 TextSignatureV1。
	if (!signature?.startsWith("{")) return undefined;
	let value: unknown;
	try { value = JSON.parse(signature); }
	catch { return undefined; }
	if (!isRecord(value) || value.v !== 1 || typeof value.id !== "string") return undefined;
	return value.phase === "commentary" || value.phase === "final_answer" ? value.phase : undefined;
}
