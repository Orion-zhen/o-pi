import { memo, useMemo } from "react";
import { BookOpen } from "lucide-react";
import { hasEntryActions, messageText, sessionTree, type EntryMessage, type SessionTreeNode } from "../../../../client/chat/session-tree.ts";
import { EntryActions } from "./entry-actions.tsx";
import type { HistoryEntry } from "../../../../protocol/messages.ts";
import { stripAnsi } from "@/ui/content/format.ts";
import { skillLoaders } from "../../../../client/chat/skill-message.ts";
import type { Send } from "@/connection/connection.ts";
import { useNavigableRows } from "@/ui/lists/use-navigable-rows.ts";
import { useTouchLayout } from "@/ui/platform/input-mode.ts";
import "./session-tree.css";

interface GraphRow {
	node: SessionTreeNode;
	lane: number;
	incoming: boolean;
}

function graphRows(roots: SessionTreeNode[]): GraphRow[] {
	const pending: GraphRow[] = roots.map((node) => ({ node, lane: 0, incoming: false })).reverse();
	const rows: GraphRow[] = [];
	for (let row = pending.pop(); row; row = pending.pop()) {
		rows.push(row);
		let lane = row.lane;
		for (const node of row.node.children.toReversed()) pending.push({ node, lane: lane++, incoming: true });
	}
	return rows;
}

const rowKey = (row: GraphRow) => row.node.entry.id;

export const SessionTree = memo(function SessionTree({ entries, leafId, send, locate }: {
	entries: HistoryEntry[]; leafId: string | null; send: Send | undefined; locate: (id: string) => void;
}) {
	const rows = useMemo(() => graphRows(sessionTree(entries, leafId)), [entries, leafId]);
	const touch = useTouchLayout();
	const list = useNavigableRows(rows, rowKey, touch ? 40 : 32);
	if (!rows.length) return <p className="tree-empty">暂无可展示的消息。</p>;
	return (
		<div ref={list.containerRef} style={list.style} className="session-tree" role="list" aria-label="会话消息树">
			{list.rows.map(({ item, index, key }) => <div key={key} data-index={index} ref={list.windowed ? list.virtualizer.measureElement : undefined} style={list.rowStyle}>
				<TreeMessage row={item} send={send} locate={locate} index={index} entryProps={list.entryProps} touch={touch} />
			</div>)}
		</div>
	);
});

function Graph({ row }: { row: GraphRow }) {
	const width = (row.lane + 1) * 14 + 4;
	const x = row.lane * 14 + 9;
	return (
		<svg className="tree-graph" width={width} height="32" viewBox={`0 0 ${width} 32`} preserveAspectRatio="none" aria-hidden="true">
			<g fill="none" stroke="currentColor" strokeWidth="1.5">
				{Array.from({ length: row.lane }, (_, lane) => <path key={lane} d={`M${lane * 14 + 9} 0V32`} />)}
				{row.incoming && <path className="tree-node" d={`M${x} 0V16`} />}
				{row.node.children.map((_, index) => {
					const lane = row.lane + row.node.children.length - 1 - index;
					return <path className={lane === row.lane ? "tree-node" : undefined} key={lane} d={`M${x} 16L${lane * 14 + 9} 32`} />;
				})}
			</g>
			<circle className="tree-node" cx={x} cy="16" r="3" fill="currentColor" />
		</svg>
	);
}

const entryTitles: Record<EntryMessage["role"], string> = {
	user: "你", assistant: "助手", bashExecution: "终端命令", compactionSummary: "上下文摘要", branchSummary: "分支摘要", custom: "扩展消息",
};

function MessagePreview({ message }: { message: EntryMessage }) {
	const content = messageText(message, "preview");
	const text = stripAnsi(content || (message.role === "assistant" ? message.errorMessage ?? "" : ""))
		.replace(/\s+/g, " ").trim();
	const preview = text.length > 160 ? `${text.slice(0, 160)}…` : text;
	return <p className="tree-message-preview">{preview || "无消息正文"}</p>;
}

const TreeMessage = memo(function TreeMessage({ row, send, locate, index, entryProps, touch }: {
	row: GraphRow; send: Send | undefined; locate: (id: string) => void;
	index: number; entryProps: ReturnType<typeof useNavigableRows>["entryProps"]; touch: boolean;
}) {
	const { entry, message } = row.node;
	const { id } = entry;
	const skill = message.role === "custom" && message.view === "skill" ? message.details : undefined;
	const skillPreview = skill ? `${skill.name} · ${skill.deduplicated ? "已加载过，未重复注入" : skillLoaders[skill.loadedBy]}` : undefined;
	const prefix = <>
		<Graph row={row} />
		<strong className="tree-role">{skill && <BookOpen aria-hidden="true" />}{skill ? "技能" : entryTitles[message.role]}</strong>
	</>;
	const label = entry.label && <span className="tree-label">{entry.label}</span>;
	const content = <>
		<button {...entryProps(index)} className="tree-jump" onClick={() => locate(id)} aria-label={`定位消息 ${id}`}>
			{touch && prefix}
			{skill ? <p className="tree-message-preview">{skillPreview}</p> : <MessagePreview message={message} />}
			{touch && label}
		</button>
		{!touch && label}
	</>;
	return <div className="tree-row" role="listitem" data-role={message.role}>
		{!touch && prefix}
		{send && hasEntryActions(message) ? <EntryActions entry={entry} message={message} send={send} menu={touch}>{content}</EntryActions> : content}
	</div>;
});
