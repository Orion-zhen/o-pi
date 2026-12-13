import type { ClientAction, ClientActionResult } from "./actions.ts";
import type { HostEvent } from "./events.ts";
import type { ClientQuery, ClientQueryResults } from "./queries.ts";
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
	dispatch<A extends ClientAction>(action: A, sessionId: string | null): Promise<ClientActionResult<A>>;
	query<Q extends ClientQuery>(query: Q, sessionId: string | null): Promise<ClientQueryResults[Q["query"]]>;
}
