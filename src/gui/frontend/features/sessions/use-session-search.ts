import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GlobalSend } from "@/connection/connection.ts";
import type { GlobalQuery, Query } from "../../../shared/protocol/queries.ts";
import type { SessionSearchHit } from "../../../shared/session-search.ts";

export type SessionSearchResults = { hits: SessionSearchHit[] } & (
	| { state: "searching"; scanned: number; total: number }
	| { state: "done" }
	| { state: "error"; message: string }
);

const starting: SessionSearchResults = { state: "searching", hits: [], scanned: 0, total: 0 };
const offline: SessionSearchResults = { state: "error", hits: [], message: "连接已断开，恢复后重新搜索。" };

export function useSessionSearch(cwd: string, connected: boolean,
	query: Query<GlobalQuery>, send: GlobalSend, reportError: (message: string) => void) {
	const [input, setInput] = useState({ cwd, text: "" });
	if (input.cwd !== cwd) setInput({ cwd, text: "" });
	const { text } = input;
	const normalized = text.trim();
	const setText = useCallback((text: string) => setInput({ cwd, text }), [cwd]);
	const [revision, setRevision] = useState(0);
	const invalidate = useCallback((workspaces: string[] | null) => {
		if (!workspaces || workspaces.includes(cwd)) setRevision(value => value + 1);
	}, [cwd]);
	const [response, setResponse] = useState<{ cwd: string; text: string; value: SessionSearchResults }>();
	const online = useRef(connected);
	online.current = connected;

	useEffect(() => {
		if (!connected || !cwd || !normalized) return;
		let disposed = false, id: string | undefined;
		const publish = (value: SessionSearchResults) => setResponse({ cwd, text: normalized, value });
		const cancel = () => {
			if (!id || !online.current) return;
			void send({ action: "cancelSessionSearch", id }).catch((error: unknown) => {
				if (online.current) reportError(error instanceof Error ? error.message : String(error));
			});
			id = undefined;
		};
		publish(starting);
		const timer = setTimeout(async () => {
			const hits: SessionSearchHit[] = [];
			try {
				let page = await query({ query: "searchSessions", cwd, text: normalized });
				id = page.id;
				while (!disposed) {
					hits.push(...page.hits);
					if (page.done) { id = undefined; publish({ state: "done", hits }); return; }
					publish({ state: "searching", hits: [...hits], scanned: page.scanned, total: page.total });
					page = await query({ query: "continueSessionSearch", id: page.id });
				}
			} catch (error) {
				if (!disposed) publish({ state: "error", hits, message: error instanceof Error ? error.message : String(error) });
			} finally { cancel(); } // 首批结果可能在清理后才返回搜索 ID。
		}, 250);
		return () => { disposed = true; clearTimeout(timer); cancel(); };
	}, [cwd, normalized, connected, revision, query, send, reportError]);

	const result = !normalized ? undefined : !connected ? offline
		: response?.cwd === cwd && response.text === normalized ? response.value : starting;
	return useMemo(() => ({ text, setText, result, invalidate }), [text, setText, result, invalidate]);
}
