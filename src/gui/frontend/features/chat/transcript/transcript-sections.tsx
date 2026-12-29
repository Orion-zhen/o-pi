import { memo, useEffect, useId, useState } from "react";
import { AnimatePresence } from "motion/react";
import { Reveal } from "@/ui/motion/animated.tsx";
import { useDisclosureMemory } from "@/ui/layout/disclosure-memory.ts";
import { Disclosure } from "@/ui/layout/disclosure.tsx";
import { CollapseBody, Collapsible, CollapsibleTrigger } from "@/ui/layout/collapsible.tsx";
import { ChevronRight } from "lucide-react";
import { replyMetrics } from "../../../../../client/chat/reply-metrics.ts";
import { messageText } from "../../../../../client/chat/session-tree.ts";
import { copyMenu } from "@/ui/platform/copy-menu.ts";
import { StreamingText } from "@/ui/content/markdown.tsx";
import { Message } from "../messages/message.tsx";
import { MessageIdentity, ReplyMetrics } from "../messages/message-meta.tsx";
import { MessageFooter } from "../messages/message-footer.tsx";
import { ToolActivity } from "../tools/tool-activity.tsx";
import { summarizeActivity } from "../../../../../client/chat/activity-summary.ts";
import { ReplyStatusLabel } from "./reply-status-label.tsx";
import { sameToolActivity } from "../../../../../client/chat/tool-activity.ts";
import type { TranscriptItem } from "../../../../../client/chat/items.ts";
import type { TranscriptReply } from "../../../../../client/chat/replies.ts";

type TextItem = Extract<TranscriptItem, { kind: "text" }>;
interface Actions { showActions: boolean; entryId: string | undefined }
type ActivityItem = Extract<TranscriptItem, { kind: "thinking" | "tool" }> & Actions;
type Section = (Extract<TranscriptItem, { kind: "text" | "message" | "error" }> & Actions)
	| { kind: "activity"; key: string; items: ActivityItem[] };

function sameActivity(a: ActivityItem, b: ActivityItem) {
	if (a.key !== b.key || a.entryId !== b.entryId || a.showActions !== b.showActions) return false;
	if (a.kind === "thinking") return b.kind === "thinking" && a.text === b.text && a.active === b.active;
	return b.kind === "tool" && a.pruned === b.pruned && sameToolActivity(a.tool, b.tool);
}

export function ReplyContent({ reply, entryIds }: { reply: TranscriptReply; entryIds: (string | undefined)[] }) {
	const id = useId();
	const [initialItems] = useState(() => new Set(reply.items.map((item) => item.key)));
	const running = reply.state === "running";
	const [open, setOpen] = useAutoFold(reply.key, running);
	const hasAnswer = reply.lastAnswer !== undefined;
	const { activityOnly, count } = reply.process;
	const title = reply.retrying ? "正在重试" : "本轮过程";
	// 有正文的消息把操作放在最后一段正文下，否则放在最后一个过程片段下。
	const targets = new Map<number, TranscriptItem>();
	for (const item of reply.items) {
		if (item.kind === "text" || targets.get(item.messageIndex)?.kind !== "text") targets.set(item.messageIndex, item);
	}
	if (reply.lastAssistant && (!running || hasAnswer)) targets.delete(reply.lastAssistant.index);
	const sections: Section[] = [];
	for (const item of reply.items) {
		const entryId = entryIds[item.messageIndex];
		const showActions = targets.get(item.messageIndex) === item;
		if (item.kind === "thinking" || item.kind === "tool") {
			const activity = { ...item, entryId, showActions };
			const previous = sections.at(-1);
			if (previous?.kind === "activity") previous.items.push(activity);
			else sections.push({ key: item.key, kind: "activity", items: [activity] });
		} else sections.push({ ...item, entryId, showActions });
	}
	const lastBody = sections.findLastIndex((section) => section.kind === "text");
	const showProcess = !activityOnly && (count > 0 || running && !hasAnswer);
	return <Collapsible className="reply-content" open={activityOnly || open} onOpenChange={setOpen}>
		{showProcess && <CollapsibleTrigger className="disclosure-trigger reply-process-trigger"
			aria-controls={sections.flatMap((section, index) => section.kind === "text" && section.answer ? [] : [`${id}-${index}`]).join(" ")}>
			<ChevronRight className="disclosure-chevron" aria-hidden="true" />
			<ProcessSummary title={title} process={reply.process} active={running && !hasAnswer} />
		</CollapsibleTrigger>}
		{sections.map(({ key, ...section }, index) => {
			const answer = section.kind === "text" && section.answer;
			const continues = (neighbor: Section | undefined) => section.kind === "text" && neighbor?.kind === "text"
				&& neighbor.messageIndex === section.messageIndex && neighbor.answer === answer;
			const first = !continues(sections[index - 1]);
			const last = !continues(sections[index + 1]);
			// 分类只改变可见性与样式，正文块始终保留原来的父节点和 key。
			return <CollapseBody key={key} id={`${id}-${index}`} open={answer || activityOnly || open}
				className={answer ? "reply-section reply-answer" : "reply-section"}
				data-tail={index === sections.length - 1 && (running || answer)}>
				{section.kind === "text" && <ReplyBody {...section} first={first} last={last} />}
				{section.kind === "activity" && <Activity id={key} items={section.items} title={activityOnly ? title : undefined}
					animateInitial={!initialItems.has(key)} tracking={running && !hasAnswer && index > lastBody} />}
				{section.kind === "message" && <Message value={section.message} entryId={section.entryId} />}
				{section.kind === "error" && <>
					<pre data-entry-id={section.entryId} className="message error">{section.text}</pre>
					{section.showActions && <MessageFooter entryId={section.entryId} />}
				</>}
			</CollapseBody>;
		})}
	</Collapsible>;
}

type BodyProps = Omit<TextItem, "key"> & Actions & { first: boolean; last: boolean };

const ReplyBody = memo(function ReplyBody({ message, model, text, active, answer, speed, entryId, first, last, showActions }: BodyProps) {
	const showMetrics = !answer && last;
	return <div className="reply-body" data-first={first} data-last={last}>
		{first && <MessageIdentity name={model} timestamp={message.timestamp} />}
		<article data-entry-id={entryId} className="message assistant" onContextMenu={copyMenu(() => messageText(message, "copy"))}>
			<StreamingText text={text} active={active} />
		</article>
		<AnimatePresence initial={false}>{(showMetrics || showActions) && !active && <Reveal>
			<MessageFooter entryId={showActions ? entryId : undefined}>
				{showMetrics && <ReplyMetrics {...replyMetrics([message])} speed={speed} scope="本条" />}
			</MessageFooter>
		</Reveal>}</AnimatePresence>
	</div>;
});

export function useAutoFold(key: string, tracking: boolean) {
	const [open, setOpen] = useDisclosureMemory(`${key}:open`, tracking);
	const [folded, setFolded] = useDisclosureMemory(`${key}:folded`, !tracking);
	useEffect(() => {
		if (!tracking && !folded) {
			setFolded(true);
			setOpen(false);
		}
	}, [tracking, folded, setFolded, setOpen]);
	return [open, setOpen] as const;
}

function ProcessSummary({ title, process: { counts, pruned }, active }: {
	title: string; process: TranscriptReply["process"]; active: boolean;
}) {
	return <span className="reply-process-summary">
		{pruned && <span>已裁剪</span>}
		<ReplyStatusLabel active={active}>{title}</ReplyStatusLabel>
		{counts.length > 0 && <span className="reply-counts">
			{counts.map(({ label, value }) => <span key={label}>{label} <b>{value}</b></span>)}
		</span>}
	</span>;
}

const Activity = memo(function Activity({ id, items, title, tracking, animateInitial }: {
	id: string; items: ActivityItem[]; title: string | undefined; tracking: boolean; animateInitial: boolean;
}) {
	const [open, setOpen] = useAutoFold(`activity:${id}`, tracking);
	const process = summarizeActivity(items);
	const summary = title ? <ProcessSummary title={title} process={process} active={tracking} /> : <span className="reply-process-summary">
		<ReplyStatusLabel active={tracking}>思考与工具</ReplyStatusLabel>
		<span className={process.pruned ? "reply-counts pruned-text-active" : "reply-counts"}>
			{process.counts.map(({ label, value, unit }) => <span key={label}>{value} {unit}{label}</span>)}
		</span>
	</span>;
	// 历史组首次展开才挂载工具。实时新增的组仍在到达时播放入场动画。
	return <Disclosure className="reply-process reply-activity" lazy={!animateInitial}
		data-entry-ids={items.map(item => item.entryId).filter(Boolean).join(" ")} open={open} onOpenChange={setOpen} summary={summary}>
		<div className="reply-process-content"><AnimatePresence initial={animateInitial}>
			{items.map((item) => <ActivityRow key={item.key} item={item} />)}
		</AnimatePresence></div>
	</Disclosure>;
}, (a, b) => a.id === b.id && a.title === b.title && a.tracking === b.tracking && a.animateInitial === b.animateInitial
	&& a.items.length === b.items.length && a.items.every((item, index) => {
		const next = b.items[index];
		return next !== undefined && sameActivity(item, next);
	}));

const ActivityRow = memo(function ActivityRow({ item }: { item: ActivityItem }) {
	const footer = item.showActions && <MessageFooter entryId={item.entryId} />;
	if (item.kind === "tool") return <Reveal data-entry-id={item.entryId}><ToolActivity tool={item.tool} />{footer}</Reveal>;
	return <Reveal><Thinking id={item.key} text={item.text} active={item.active} entryId={item.entryId} />{footer}</Reveal>;
}, (a, b) => sameActivity(a.item, b.item));

function Thinking({ id, text, active, entryId }: { id: string; text: string; active: boolean; entryId: string | undefined }) {
	const [open, setOpen] = useDisclosureMemory(`${id}:open`, active);
	const [wasActive, setWasActive] = useDisclosureMemory(`${id}:active`, active);
	useEffect(() => { if (wasActive !== active) { setWasActive(active); setOpen(active); } }, [active, wasActive, setWasActive, setOpen]);
	return <Disclosure data-entry-id={entryId} className="thinking activity-thinking" lazy open={open} onOpenChange={setOpen} summary={<>
		<ReplyStatusLabel active={active}>{active ? "思考中" : "思考"}</ReplyStatusLabel>
	</>}>
		<div className="thinking-content message"><StreamingText text={text} active={active} /></div>
	</Disclosure>;
}
