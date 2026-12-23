import { useEffect, useMemo } from "react";
import type { SessionState } from "@/features/sessions/session-state.ts";
import type { GuiConnection } from "../../shared/protocol/connection.ts";
import type { BoundAction } from "@/connection/connection.ts";
import type { ClientActionResult } from "../../../protocol/actions.ts";
import type { Query } from "../../../protocol/queries.ts";
import { loginMethod, useAuthActions } from "@/features/auth/use-auth-actions.ts";

export function useSessionCommands({ send, query, connected }: Pick<GuiConnection, "send" | "query"> & { connected: boolean }, session: SessionState | null, closePanel: () => void) {
	const auth = useAuthActions(closePanel);
	const { login, resume, finish } = auth;
	useEffect(() => { if (!connected) finish(); }, [connected, finish]);
	const id = session?.target.id ?? null;
	const commands = useMemo(() => {
		if (id === null) return null;
		function dispatch<A extends BoundAction>(action: A): Promise<ClientActionResult<A>>;
		function dispatch(action: BoundAction): Promise<ClientActionResult> {
			const method = loginMethod(action);
			if (method) return login(method, () => send(action, id));
			if (action.action === "dialog" && action.value !== null) resume();
			return send(action, id);
		}
		const read: Query = request => query(request, id);
		return { send: dispatch, query: read };
	}, [id, send, query, login, resume]);
	const bound = useMemo(() => session && commands && { ...session, ...commands }, [session, commands]);
	return { session: bound, auth };
}
