import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientAction } from "../../../../protocol/actions.ts";
import type { ClientEvent } from "../../../../protocol/events.ts";
import { isMcpLogin, parseCommand } from "../../../../harness/context/commands.ts";
import { OAuthBrowser } from "./oauth-browser.ts";

type LoginMethod = Extract<ClientAction, { action: "login" }>["type"];

export function loginMethod(action: ClientAction): LoginMethod | undefined {
	if (action.action === "login") return action.type;
	if (action.action !== "prompt") return;
	const command = parseCommand(action.text);
	if (command?.name === "mcp" && isMcpLogin(command.args)) return "oauth";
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
		if (event.type !== "auth") return;
		const { value } = event;
		if (!value) { finish(); return; }
		setAuth(value);
		if (value.type !== "auth_url" && value.type !== "device_code") return;
		const url = value.type === "auth_url" ? value.url : value.verificationUriComplete ?? value.verificationUri;
		if (value.type === "device_code") setDeviceCode(value.userCode);
		setAuthUrl(url);
		void browser.open(url).catch((error: unknown) => setError(String(error)));
	};
	const login = useCallback((method: LoginMethod, dispatch: () => Promise<unknown>): Promise<void> => {
		if (pending.current) return pending.current;
		const run = async () => {
			if (method === "oauth") {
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
