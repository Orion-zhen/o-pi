import { useMemo } from "react";
import { transcriptReplies } from "../../../../../harness/runtime/presentation/transcript/transcript-replies.ts";
import { idleTranscript, isReplyBoundary, type TranscriptSource } from "../../../../../harness/runtime/presentation/transcript/transcript-items.ts";

/** 流式更新只投影最后一个消息组，历史分组不随每段输出重新构造。 */
export function useTranscriptRows(source: TranscriptSource, pruned: ReadonlySet<string>) {
	const history = useMemo(() => {
		const offset = source.messages.findLastIndex(isReplyBoundary);
		const unsplit = { rows: [], offset: 0, messages: source.messages };
		if (offset <= 0) return unsplit;
		// 扩展消息或导入记录可能把调用与结果分隔到两组，仍按完整历史关联。
		const calls = new Map<string, boolean>();
		const results = new Map<string, boolean>();
		for (const [index, message] of source.messages.entries()) {
			if (message.role === "assistant") for (const block of message.content) { if (block.type === "toolCall") calls.set(block.id, index < offset); }
			if (message.role === "toolResult") results.set(message.toolCallId, index < offset);
		}
		for (const [id, before] of results) if (calls.has(id) && calls.get(id) !== before) return unsplit;
		// 下一组起点只用于判定上一轮是否接续，交给后面的实时分组显示。
		const rows = transcriptReplies({ ...idleTranscript, models: source.models, messages: source.messages.slice(0, offset + 1) }, pruned);
		rows.pop();
		return { rows, offset, messages: source.messages.slice(offset) };
	}, [source.messages, source.models, pruned]);
	return useMemo(() => [...history.rows, ...transcriptReplies({ ...source, messages: history.messages }, pruned, history.offset)],
		[history, source.streamingMessage, source.liveTools, source.streaming, source.retrying, source.compacting, pruned]);
}
