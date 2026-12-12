import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GlobalSend } from "@/connection/connection.ts";
import type { GlobalQuery, Query } from "../../../../harness/runtime/presentation/protocol/queries.ts";
import type { SessionSearchHit } from "../../../../harness/runtime/presentation/session-search.ts";
import { searchSessions } from "../../../../harness/runtime/presentation/session-list.ts";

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
		const publish = (value: SessionSearchResults) => setResponse({ cwd, text: normalized, value });
		const hits: SessionSearchHit[] = [];
		publish(starting);
		return searchSessions(cwd, normalized, {
			query,
			cancel(id) {
				if (online.current) void send({ action: "cancelSessionSearch", id }).catch((error: unknown) => {
					if (online.current) reportError(error instanceof Error ? error.message : String(error));
				});
			},
			page(page) {
				hits.push(...page.hits);
				publish(page.done ? { state: "done", hits } : { state: "searching", hits: [...hits], scanned: page.scanned, total: page.total });
			},
			error: message => publish({ state: "error", hits, message }),
		});
	}, [cwd, normalized, connected, revision, query, send, reportError]);

	const result = !normalized ? undefined : !connected ? offline
		: response?.cwd === cwd && response.text === normalized ? response.value : starting;
	return useMemo(() => ({ text, setText, result, invalidate }), [text, setText, result, invalidate]);
}
