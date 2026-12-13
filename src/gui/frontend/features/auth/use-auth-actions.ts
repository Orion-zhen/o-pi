import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientAction } from "../../../../protocol/actions.ts";
import type { ClientEvent } from "../../../../protocol/events.ts";
import { isMcpLogin, parseCommand } from "../../../../harness/context/commands.ts";
import { OAuthBrowser } from "./oauth-browser.ts";

type LoginAction = Extract<ClientAction, { action: "login" | "prompt" }>;
export function isLoginAction(action: ClientAction): action is LoginAction {
	if (action.action !== "prompt") return action.action === "login";
	const command = parseCommand(action.text);
	return command?.name === "mcp" && isMcpLogin(command.args);
}

export function useAuthActions(closePanel: () => void) {
	const [auth, setAuth] = useState<Extract<ClientEvent, { type: "auth" }>["value"]>();
	const [authUrl, setAuthUrl] = useState<string>();
	const [deviceCode, setDeviceCode] = useState<string>();
	const [error, setError] = useState("");
	const [browser] = useState(() => new OAuthBrowser());
	const pending = useRef<Promise<void> | undefined>(undefined);
	const finish = useCallback(() => { browser.finish(); setAuth(undefined); setAuthUrl(undefined); setDeviceCode(undefined); setError(""); }, [browser]);
	useEffect(() => () => browser.finish(), [browser]);
	const receive = (event: ClientEvent) => {
		if (event.type === "dialogs" && event.value.length) browser.waitForInput();
		if (event.type === "snapshot" && !event.value) setAuth(undefined);
		if (event.type !== "auth") return;
		if (!event.value) { finish(); return; }
		setAuth(event.value);
		const url = event.value.type === "auth_url" ? event.value.url
			: event.value.type === "device_code" ? event.value.verificationUri : undefined;
		if (event.value.type === "device_code") setDeviceCode(event.value.userCode);
		if (url) { setAuthUrl(url); void browser.open(url).catch((error: unknown) => setError(String(error))); }
	};
	const login = useCallback((action: LoginAction, dispatch: () => Promise<void>): Promise<void> => {
		if (pending.current) return pending.current;
		const run = async () => {
			if (action.action === "prompt" || action.type === "oauth") {
				closePanel(); setAuthUrl(undefined); setDeviceCode(undefined); browser.prepare();
			}
			await dispatch();
		};
		pending.current = run().finally(() => { pending.current = undefined; finish(); });
		return pending.current;
	}, [browser, finish, closePanel]);
	const resume = useCallback(() => browser.resume(), [browser]);
	return { auth, authUrl, deviceCode, receive, login, resume, finish, error, setError };
}
