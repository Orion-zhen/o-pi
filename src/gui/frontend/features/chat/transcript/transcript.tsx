import { memo, useMemo, useRef } from "react";
import { AnimatePresence } from "motion/react";
import { fade } from "@/ui/motion/transitions.ts";
import { Fade, Reveal } from "@/ui/motion/animated.tsx";
import { Message } from "../messages/message.tsx";
import { MessageIdentity, ReplyMetrics } from "../messages/message-meta.tsx";
import { MessageFooter } from "../messages/message-footer.tsx";
import { ReplyContent, useAutoFold } from "./transcript-sections.tsx";
import { ReplyBreathing, replyTiming } from "./reply-breathing.tsx";
import type { TranscriptSource } from "../../../../../client/chat/items.ts";
import type { TranscriptReply, TranscriptRow } from "../../../../../client/chat/replies.ts";
import { TranscriptNavigation } from "./transcript-navigation.tsx";
import { useTranscriptRows } from "./use-transcript-rows.ts";
import { NoticeGroupContent, type NoticeGroup } from "../messages/notices.tsx";

interface InlineNotice { group: NoticeGroup; live: boolean; clear(ids: string[]): void }
type Row = TranscriptRow | ({ kind: "notices"; key: string } & InlineNotice);
const noEntries: (string | undefined)[] = [];
const noPrunedTools = new Set<string>();

export const Transcript = memo(function Transcript({ source, entryIds = noEntries, notices, prunedToolCallIds = noPrunedTools }: {
	source: TranscriptSource;
	entryIds?: (string | undefined)[];
	notices?: { groups: NoticeGroup[]; tail: number; clear(ids: string[]): void } | undefined;
	prunedToolCallIds?: ReadonlySet<string>;
}) {
	const replies = useTranscriptRows(source, prunedToolCallIds);
	const rows = useMemo(() => {
		if (!notices?.groups.length) return replies;
		const rows: Row[] = [...replies];
		for (const [inserted, group] of notices.groups.entries()) {
			const next = replies.findIndex(row => rowLastIndex(row) >= group.anchor);
			rows.splice(next < 0 ? rows.length : next + inserted, 0, { kind: "notices", key: `notices:${group.anchor}`, group,
				live: group.anchor >= notices.tail, clear: notices.clear });
		}
		return rows;
	}, [replies, notices]);
	const initialCount = useRef(rows.length);
	if (!rows.length) return null;
	return <TranscriptNavigation>
		<AnimatePresence initial={false} presenceAffectsLayout={false}>{rows.map((row, index) =>
			<TimelineRow key={row.key} row={row} index={index} animate={index >= initialCount.current} entryIds={entryIds} />
		)}</AnimatePresence>
	</TranscriptNavigation>;
});

// 流式追加时已完成的行保持引用不变，连同行内动画一起复用。
const TimelineRow = memo(function TimelineRow({ row, index, animate, entryIds }: {
	row: Row; index: number; animate: boolean; entryIds: (string | undefined)[];
}) {
	return <Fade initial={animate ? fade.initial : false} className="transcript-row" data-first={index === 0}
		role="article" tabIndex={-1} aria-label={`消息 ${index + 1}`} aria-description="上下键浏览，回车进入操作，Esc 返回消息">
		<AnimatePresence initial={false} presenceAffectsLayout={false}>
			{row.kind === "message" ? <Message key={row.key} value={row.message} entryId={entryIds[row.messageIndex]} />
				: row.kind === "reply" ? <Reply key={row.key} reply={row} entryIds={entryIds} />
				: <InlineNotices key={row.group.latestId} group={row.group} live={row.live} clear={row.clear} />}
		</AnimatePresence>
	</Fade>;
});

function InlineNotices({ group, live, clear }: InlineNotice) {
	const [open, setOpen] = useAutoFold(`notices:${group.latestId}`, live);
	return <NoticeGroupContent group={group} clear={clear} open={open} onOpenChange={setOpen} />;
}

function rowLastIndex(row: TranscriptRow): number {
	return row.kind === "message" ? row.messageIndex : row.messageIndices.at(-1) ?? -1;
}

const Reply = memo(function Reply({ reply, entryIds }: { reply: TranscriptReply; entryIds: (string | undefined)[] }) {
	const running = reply.state === "running";
	const { lastAnswer } = reply;
	const outcome = reply.state === "paused" ? "已暂停" : reply.state === "failed" ? "回复失败" : reply.state === "stopped" ? "已停止" : reply.state === "continued" ? "已接续" : "未收到完整回复";
	return <section className="assistant-reply" style={replyTiming} data-state={reply.state} data-entry-ids={reply.messageIndices.map((index) => entryIds[index]).filter(Boolean).join(" ")}>
		<ReplyContent reply={reply} entryIds={entryIds} />
		<AnimatePresence initial={false}>
			{running ? <ReplyBreathing key="breathing" pausing={reply.pausing} compacting={reply.compacting} />
				: <Reveal key="result">
					{reply.lastAssistant && !lastAnswer && <MessageIdentity name={reply.lastAssistant.model} timestamp={reply.lastAssistant.timestamp} />}
					{reply.state !== "completed" && <div className="reply-outcome" role={reply.state === "failed" ? "alert" : "status"}>
						<span>{outcome}</span>
						{reply.error && <pre>{reply.error}</pre>}
					</div>}
					{reply.lastAssistant && <MessageFooter entryId={entryIds[reply.lastAssistant.index]}>
						<ReplyMetrics {...reply.metrics} speed={lastAnswer?.speed ?? null} />
					</MessageFooter>}
				</Reveal>}
		</AnimatePresence>
	</section>;
});
