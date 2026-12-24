import { memo, useCallback, useMemo, useState } from "react";
import { useWindowRefresh } from "@/connection/use-window-refresh.ts";
import { sessionList } from "../../../../client/session-list.ts";
import type { GlobalQuery, Query } from "../../../../protocol/queries.ts";
import { useOperation } from "@/connection/use-operation.ts";
import { AnimatePresence, motion } from "motion/react";
import { listDepth, settle } from "@/ui/motion/transitions.ts";
import { Fade } from "@/ui/motion/animated.tsx";
import { useStartupLists } from "@/ui/motion/startup-entrance.tsx";
import { RefreshCw } from "lucide-react";
import type { SessionInfo } from "../../../../harness/session/history/types.ts";
import type { GlobalSend } from "@/connection/connection.ts";
import type { SessionReadState, SessionRow } from "./use-session-activity.ts";
import { useSessionSearch } from "./use-session-search.ts";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { HistorySessionRow, type SessionRowAction } from "./history-session-row.tsx";
import { ListScroll } from "@/ui/lists/list-scroll.tsx";
import { useNavigableRows } from "@/ui/lists/use-navigable-rows.ts";
import "./sessions.css";

const sessionKey = (row: SessionRow) => row.key;

export function useSessionHistory({ cwd, sessions, activity, selectedId, historyRevision, connected, globalSend: send, globalQuery, setError }: {
	cwd: string; sessions: SessionInfo[] | undefined; activity: SessionReadState[]; selectedId: string | null; historyRevision: number;
	connected: boolean; globalSend: GlobalSend; globalQuery: Query<GlobalQuery>; setError: (message: string) => void;
}) {
	const [refreshState, setRefreshState] = useState<"idle" | "pending" | "failed">("idle");
	const refresh = useCallback(async (force = false) => {
		setRefreshState("pending");
		try {
			await send({ action: "sessions", ...(force && { force }) });
			setRefreshState("idle");
		} catch (error) {
			setRefreshState("failed");
			setError(String(error));
		}
	}, [send, setError]);
	useWindowRefresh(connected, refresh);
	const search = useSessionSearch(cwd, connected, globalQuery, send, setError, historyRevision);
	const items = useMemo(() => sessionList(cwd, sessions ?? [], activity, selectedId), [cwd, sessions, activity, selectedId]);
	return {
		text: search.text, setText: search.setText,
		list: { items, loaded: sessions !== undefined, refreshState, refresh, connected, send, search: search.result },
	};
}

export type SessionHistoryView = ReturnType<typeof useSessionHistory>;

type HistoryProps = SessionHistoryView["list"] & { close: () => void };

export const SessionHistory = memo(function SessionHistory({ refreshState, refresh, ...rows }: HistoryProps) {
	const { loaded, connected, search } = rows;
	const refreshing = refreshState === "pending";
	return <section className="session-history" aria-label="历史会话">
		<div className="history-heading">
			<h2>会话</h2>
			<IconButton label="刷新会话" disabled={refreshing || !connected} onClick={() => void refresh(true)}>
				<RefreshCw className={refreshing ? "animate-spin" : undefined} />
			</IconButton>
		</div>
		<Feedback message={search?.state === "searching" ? `正在搜索${search.total ? ` ${search.scanned}/${search.total}` : ""}…` : ""} />
		<Feedback compact message={search?.state === "error" ? search.message : ""} tone="error" />
		<ListScroll className="history-scroll">
			<AnimatePresence initial={false} mode="wait">
				<Fade key={search ? "search" : "sessions"}>
					<Feedback message={connected && !loaded && refreshState !== "failed" ? "正在读取历史会话…" : ""} />
					<SessionRows {...rows} />
				</Fade>
			</AnimatePresence>
		</ListScroll>
	</section>;
});

function SessionRows({ items, loaded, send, connected, close, search }: Omit<HistoryProps, "refreshState" | "refresh">) {
	const { run: open, pending: switching, error } = useOperation(async (item: SessionRow) => {
		if (!item.selected) await send({ action: "openSession", ...item.target });
	}, close);
	const [operations, setOperations] = useState(() => new Map<string, "pending" | { error: string }>());
	const run = async (action: SessionRowAction) => {
		if (operations.get(action.path) === "pending") return;
		setOperations(current => new Map(current).set(action.path, "pending"));
		try { await send(action); }
		catch (error) {
			setOperations(current => new Map(current).set(action.path, { error: error instanceof Error ? error.message : String(error) }));
			return;
		}
		setOperations(current => { const next = new Map(current); next.delete(action.path); return next; });
	};
	const disabled = switching || !connected;
	const canOpen = (item: SessionRow) => !disabled && (operations.get(item.key) !== "pending" || item.activity?.state === "waiting");
	const matches = useMemo(() => new Map(search?.hits.map((hit) => [hit.path, hit])), [search?.hits]);
	const searching = search !== undefined;
	const visible = useMemo(() => {
		if (!searching) return items;
		const titles: SessionRow[] = [], content: SessionRow[] = [];
		for (const item of items) {
			const match = item.path ? matches.get(item.path) : undefined;
			if (match) (match.source === "title" ? titles : content).push(item);
		}
		return [...titles, ...content];
	}, [items, searching, matches]);
	const visibleKeys = useMemo(() => new Set(visible.map((item) => item.key)), [visible]);
	const list = useNavigableRows(visible, sessionKey, search ? 64 : 44, 20, canOpen);
	const { lists, ...interaction } = useStartupLists("sessions", !search && loaded, list.rows.map((row) => row.key), list.root);
	const rows = list.rows.map(({ item, index }) => {
		const operation = operations.get(item.key);
		// Motion 复用行节点时不会补调新增的 ref，普通布局也需登记测量节点。
		return <motion.div key={item.key} layout={list.windowed ? "position" : false} layoutDependency={visible}
			initial={false} {...(list.windowed ? {} : { animate: { height: "auto", paddingBottom: "var(--space-1)" }, exit: "exit" })}
			variants={{ exit: (visible: ReadonlySet<string>) => visible.has(item.key) ? { transition: { duration: 0 } } : { height: 0, paddingBottom: 0 } }}
			transition={list.windowed ? settle : listDepth.transition}
			data-index={index} className={list.windowed ? "history-virtual-row" : undefined}
			ref={list.virtualizer.measureElement}
			style={{ minWidth: 0, ...list.rowStyle, ...(!list.windowed && { overflow: "clip" }) }}>
			<HistorySessionRow item={item} entry={list.entryProps(index)} lists={lists} openDisabled={!canOpen(item)} actionsDisabled={disabled || operation === "pending"}
				error={typeof operation === "object" ? operation.error : ""} run={run} animated={!list.windowed} open={open} match={matches.get(item.path ?? "")} />
		</motion.div>;
	});
	return <><Feedback compact message={error} tone="error" /><div ref={list.containerRef} style={list.style} className="workspace-session-list" {...interaction}>
		<AnimatePresence initial={Boolean(lists)} custom={visibleKeys}>{rows}</AnimatePresence>
		{!visible.length && loaded && (!search || search.state === "done") && <p className="history-hint">{search ? "没有匹配的会话" : "暂无历史会话"}</p>}
	</div></>;
}
