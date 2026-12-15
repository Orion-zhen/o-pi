import { modelIndex } from "../model-catalog.ts";
import { summarizeActivity } from "./activity-summary.ts";
import { replyMetrics } from "./reply-metrics.ts";
import { getAssistantPerformance } from "../../harness/observability/message-performance/types.ts";
import { isRecord } from "../../harness/platform/record.ts";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { idleTranscript, isReplyBoundary, type TranscriptItem, type TranscriptSource } from "./items.ts";
import type { ChatMessage, ToolState } from "../../protocol/messages.ts";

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
interface ReplyDraft extends Pick<TranscriptReply, "key" | "items" | "messageIndices"> {
	assistants: AssistantMessage[];
	lastAssistant: { message: AssistantMessage; index: number; identity: { model: string; timestamp: number } } | undefined;
}

function callIds(message: ChatMessage) {
	return message.role === "assistant" ? message.content.flatMap(block => block.type === "toolCall" ? [block.id] : []) : [];
}

type LiveTranscript = Omit<TranscriptSource, "messages" | "models">;

/** 流式更新只重建最后一组。跨组的工具调用和结果仍需按整段历史关联。 */
export function prepareTranscript(messages: ChatMessage[], models: TranscriptSource["models"], pruned: ReadonlySet<string>) {
	const full = (live: LiveTranscript) => transcriptReplies({ ...live, models, messages }, pruned);
	const offset = messages.findLastIndex(isReplyBoundary);
	if (offset <= 0) return full;
	// 保留下一组起点以判断上一轮是否接续，起点本身交给实时组显示。
	const history = messages.slice(0, offset + 1);
	const tail = messages.slice(offset);
	// 历史里已配对的 ID 可以在新一轮复用，只有未配对的调用或结果需要跨组查找。
	const calls = new Set(history.flatMap(callIds));
	const results = new Set(history.flatMap(message => message.role === "toolResult" ? [message.toolCallId] : []));
	const pending = calls.difference(results);
	const orphaned = results.difference(calls);
	const crosses = (message: ChatMessage) => message.role === "toolResult"
		? pending.has(message.toolCallId) : orphaned.size > 0 && callIds(message).some(id => orphaned.has(id));
	if (tail.some(crosses)) return full;
	const rows = transcriptReplies({ ...idleTranscript, models, messages: history }, pruned);
	rows.pop();
	return (live: LiveTranscript) => {
		const message = live.streamingMessage;
		if (message && crosses(message) || live.liveTools.some(tool => pending.has(tool.toolCallId))) return full(live);
		return rows.concat(transcriptReplies({ ...live, models, messages: tail }, pruned, offset));
	};
}

/** 每条用户消息开启一组，直接按消息顺序投影。工具结果按调用 ID 关联。 */
export function transcriptReplies(source: TranscriptSource, prunedToolCallIds: ReadonlySet<string>, offset = 0): TranscriptRow[] {
	const messages = source.streamingMessage ? [...source.messages, source.streamingMessage] : source.messages;
	const lastAssistant = messages.findLastIndex((message) => message.role === "assistant");
	const results = new Map(messages.flatMap((message) => message.role === "toolResult" ? [[message.toolCallId, message] as const] : []));
	const live = new Map(source.liveTools.map((event) => [event.toolCallId, event]));
	const calls = new Set(messages.flatMap(callIds));
	const models = modelIndex(source.models);
	const rows: TranscriptRow[] = [];
	let current: ReplyDraft | undefined;
	function begin(key: string) {
		current = { key: `reply:${key}`, items: [], messageIndices: [], assistants: [], lastAssistant: undefined };
		return current;
	}
	function flush(next?: ChatMessage) {
		if (!current) return;
		const reply = finishReply(current, source, next);
		if (reply) rows.push(reply);
		current = undefined;
	}
	function activity(id: string, name: string, args: unknown, idle: ToolState, messageIndex: number): TranscriptItem {
		const result = results.get(id);
		const event = live.get(id);
		const output = result?.output ?? event?.output;
		const completion = result ?? event?.completion;
		const preview = output?.preview;
		const paused = isRecord(preview?.details) && preview.details.status === "paused";
		const nestedCalls = result?.nestedCalls ?? event?.nestedCalls;
		const state = completion
			? paused ? "paused" : preview?.aborted ? "stopped" : completion.isError ? "failed" : "completed"
			: event ? "running" : idle;
		return {
			key: `tool:${id}`, kind: "tool", messageIndex, pruned: prunedToolCallIds.has(id),
			tool: { id, name, args, state, output, durationMs: completion?.durationMs, nestedCalls },
		};
	}
	messages.forEach((message, index) => {
		if (message.role === "system") return;
		const messageIndex = index + offset;
		const key = `message:${messageIndex}:${message.timestamp}`;
		if (isReplyBoundary(message)) {
			flush(message);
			rows.push({ key, kind: "message", messageIndex, message });
			if (message.role === "user") begin(`user:${messageIndex}:${message.timestamp}`);
			return;
		}
		if (message.role === "custom" && !current) {
			if (message.display !== false) rows.push({ key, kind: "message", messageIndex, message });
			return;
		}
		const reply = current ?? begin(`history:${messageIndex}:${message.timestamp}`);
		reply.messageIndices.push(messageIndex);
		if (message.role === "toolResult") {
			// 压缩或导入的历史可能只保留结果，仍允许查看。
			if (!calls.has(message.toolCallId)) reply.items.push(activity(message.toolCallId, message.toolName, undefined, "unavailable", messageIndex));
		} else if (message.role === "assistant") {
			reply.assistants.push(message);
			const streaming = message === source.streamingMessage;
			const model = models.get(`${message.provider}/${message.model}`);
			const requested = model?.name ?? message.model;
			const identity = { model: message.responseModel && message.responseModel !== message.model
				? `${requested} → ${message.responseModel}` : requested, timestamp: message.timestamp };
			reply.lastAssistant = { message, index: messageIndex, identity };
			const metrics = replyMetrics([message]);
			const bodyTps = getAssistantPerformance(message)?.bodyTps;
			message.content.forEach((block, blockIndex) => {
				const blockKey = `${key}:${blockIndex}`;
				if (block.type === "toolCall") {
					const idle = message.stopReason === "aborted" ? "stopped" : streaming ? "preparing"
						: source.streaming && index === lastAssistant ? "pending" : "unavailable";
					reply.items.push(activity(block.id, block.name, block.arguments, idle, messageIndex));
				} else if (block.type === "thinking") {
					if (block.thinking && !block.redacted) reply.items.push({
						key: blockKey, messageIndex, kind: "thinking", text: block.thinking,
						active: streaming && blockIndex === message.content.length - 1,
					});
				} else if (block.text.trim()) reply.items.push({ key: blockKey, messageIndex, blockIndex, kind: "text", text: block.text, answer: false,
					active: streaming, identity, metrics,
					speed: bodyTps?.[blockIndex] ?? null });
			});
			if (message.errorMessage) reply.items.push({ key: `${key}:error`, messageIndex, kind: "error", text: message.errorMessage });
		} else if (message.display !== false) reply.items.push({ key, kind: "message", messageIndex, message });
	});
	flush();
	return rows;
}

function finishReply(draft: ReplyDraft, source: TranscriptSource, next?: ChatMessage): TranscriptReply | undefined {
	const active = !next && (source.streaming || source.retrying || !!source.compacting);
	if (!draft.items.length && !draft.lastAssistant && !active) return;
	const last = draft.lastAssistant;
	const message = last?.message;
	const retrying = active && source.retrying;
	const error = active ? undefined : message?.errorMessage;
	const items = error ? draft.items.filter(item => item.kind !== "error" || item.messageIndex !== last?.index) : draft.items;
	const lastAnswer = last && !retrying ? markAnswers(items, last.message, last.index) : undefined;
	// 接续只描述消息间的关系，不把截断、缺失结果或中止的工具阶段当成正常结束。
	const continued = next?.role === "user" && !error
		&& (message?.stopReason === "stop" || message?.stopReason === "toolUse" || message?.stopReason === "deferred")
		&& message.content.length > 0
		&& items.every((item) => item.kind !== "tool" || item.messageIndex !== last?.index
			|| item.tool.state === "completed" || item.tool.state === "failed");
	const state: ReplyState = active ? "running"
		: !next && source.canResume ? "paused"
		: message?.stopReason === "aborted" ? "stopped"
		: message?.stopReason === "error" ? "failed"
		: message?.stopReason === "stop" && lastAnswer ? "completed"
		: items.some(item => item.kind === "tool" && item.messageIndex === last?.index && item.tool.state === "paused") ? "paused"
		: continued ? "continued" : "incomplete";
	const lastAssistant = last ? { index: last.index, ...last.identity } : undefined;
	const metrics = replyMetrics(draft.assistants);
	return { kind: "reply", lastAssistant, metrics, key: draft.key, messageIndices: draft.messageIndices, state, retrying,
		pausing: active && source.pausing, compacting: active && source.compacting, items, lastAnswer, error,
		process: summarizeActivity(items),
	};
}

function markAnswers(items: TranscriptItem[], message: AssistantMessage, index: number) {
	if (message.stopReason === "toolUse" || message.stopReason === "deferred" || message.content.some(block => block.type === "toolCall")) return;
	// 有阶段标记时只认 final_answer，否则保留最后一条模型消息尾部连续的正文。
	const phases = message.content.map(block => block.type === "text" ? textPhase(block.textSignature) : "thinking");
	const explicit = phases.includes("final_answer");
	const boundary = phases.findLastIndex(phase => phase === "thinking" || phase === "commentary");
	let lastAnswer: TranscriptReply["lastAnswer"];
	for (const item of items) {
		if (item.kind !== "text" || item.messageIndex !== index) continue;
		item.answer = explicit ? phases[item.blockIndex] === "final_answer" : item.blockIndex > boundary;
		if (item.answer) lastAnswer = item;
	}
	return lastAnswer;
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
