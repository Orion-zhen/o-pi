import { useEffect, useMemo } from "react";
import type { SessionState } from "@/features/sessions/session-state.ts";
import type { useConnection } from "@/connection/use-connection.ts";
import type { BoundAction, ClientActionResult } from "../../../../protocol/actions.ts";
import { loginMethod, useAuthActions } from "@/features/auth/use-auth-actions.ts";

export function useSessionCommands({ session: bind, connected }: Pick<ReturnType<typeof useConnection>, "session" | "connected">, session: SessionState | null, closePanel: () => void) {
	const auth = useAuthActions(closePanel);
	const { login, resume, finish } = auth;
	useEffect(() => { if (!connected) finish(); }, [connected, finish]);
	const id = session?.target.id ?? null;
	const commands = useMemo(() => {
		if (id === null) return null;
		const { dispatch, query } = bind(id);
		function send<A extends BoundAction>(action: A): Promise<ClientActionResult<A>>;
		function send(action: BoundAction): Promise<ClientActionResult> {
			const method = loginMethod(action);
			if (method) return login(method, () => dispatch(action));
			if (action.action === "dialog" && action.value !== null) resume();
			return dispatch(action);
		}
		return { send, query };
	}, [id, bind, login, resume]);
	const bound = useMemo(() => session && commands && { ...session, ...commands }, [session, commands]);
	return { session: bound, auth };
}
