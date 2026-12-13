import type { GlobalQuery, Query } from "../protocol/queries.ts";
import type { SessionSearchPage } from "../protocol/session-search.ts";

let searchSequence = 0;

/** 每个客户端独立管理任务，在请求发出前分配标识，以便首批返回前也能取消。 */
export function searchSessions(cwd: string, text: string, client: {
	query: Query<Extract<GlobalQuery, { query: "searchSessions" | "continueSessionSearch" }>>;
	cancel(id: number): void;
	page(value: SessionSearchPage): void;
	error(message: string): void;
}) {
	const id = ++searchSequence;
	let active = false;
	const timer = setTimeout(async () => {
		active = true;
		try {
			let page = await client.query({ query: "searchSessions", id, cwd, text });
			while (active) {
				active = !page.done;
				client.page(page);
				if (!active) return;
				page = await client.query({ query: "continueSessionSearch", id });
			}
		} catch (error) {
			if (!active) return;
			cancel();
			client.error(error instanceof Error ? error.message : String(error));
		}
	}, 250);
	function cancel() {
		clearTimeout(timer);
		if (!active) return;
		active = false;
		client.cancel(id);
	}
	return cancel;
}
