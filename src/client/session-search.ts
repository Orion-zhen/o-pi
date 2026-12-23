import type { GlobalQuery, Query } from "../protocol/queries.ts";
import type { SessionSearchPage } from "../protocol/session-search.ts";
import { readResult } from "./latest-request.ts";

type SearchQuery = Extract<GlobalQuery, { query: "searchSessions" | "continueSessionSearch" }>;
let searchSequence = 0;

/** 每个客户端独立管理任务，在请求发出前分配标识，以便首批返回前也能取消。 */
export function searchSessions(cwd: string, text: string, client: {
	query: Query<SearchQuery>;
	cancel(id: number): void;
	page(value: SessionSearchPage): void;
	error(message: string): void;
}) {
	const id = ++searchSequence;
	let active = false;
	const timer = setTimeout(async () => {
		active = true;
		let request: SearchQuery = { query: "searchSessions", id, cwd, text };
		try {
			while (active) {
				const result = await readResult(() => client.query(request));
				if (!active) return;
				if (result.state === "error") return client.error(result.message);
				active = !result.value.done;
				client.page(result.value);
				request = { query: "continueSessionSearch", id };
			}
		} finally { cancel(); }
	}, 250);
	function cancel() {
		clearTimeout(timer);
		if (!active) return;
		active = false;
		client.cancel(id);
	}
	return cancel;
}
