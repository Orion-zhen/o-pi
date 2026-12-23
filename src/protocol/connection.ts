import type { ActionRequest, BoundAction, ClientActionResult, GlobalAction } from "./actions.ts";
import type { HostEvent } from "./events.ts";
import type { ClientQueryResults, GlobalQuery, Query, QueryRequest, WorkspaceQuery } from "./queries.ts";
import type { ClientAttention } from "./schema.ts";

/** TUI 和 GUI 通道使用同一份宿主接口。 */
export interface HostConnection {
	readonly id: string;
	readonly closed: boolean;
	workspacePaths(cwd: string, signal: AbortSignal): Promise<string[]>;
	readImageResource(token: string, signal: AbortSignal): Promise<Uint8Array>;
	connect(receive: (event: HostEvent) => void, onClose?: () => void): {
		attend(value: ClientAttention): void;
		close(): void;
	};
	dispatch<R extends ActionRequest>(request: R): Promise<ClientActionResult<R["value"]>>;
	query<R extends QueryRequest>(request: R): Promise<ClientQueryResults[R["value"]["query"]]>;
}

/** 会话命令捕获提交目标，切换会话不改变在途请求的归属。 */
export function bindRequests(client: Pick<HostConnection, "dispatch" | "query">) {
	const globalQuery: Query<GlobalQuery> = value => client.query({ sessionId: null, value });
	const workspaceQuery: Query<WorkspaceQuery> = value => client.query({ sessionId: null, value });
	return {
		global: { dispatch: (value: GlobalAction) => client.dispatch({ sessionId: null, value }), query: globalQuery },
		workspace: { query: workspaceQuery },
		session(sessionId: string) {
			const query: Query = value => client.query({ sessionId, value });
			return { dispatch: <A extends BoundAction>(value: A) => client.dispatch({ sessionId, value }), query };
		},
	};
}
