import { act } from "react";
import { expect, it, vi } from "vitest";
import { useSessionCommands } from "../../../../../src/gui/frontend/app/session/use-session-commands.ts";
import { AuthBanner } from "../../../../../src/gui/frontend/features/auth/auth-banner.tsx";
import { SessionStream, type SessionState } from "../../../../../src/gui/frontend/features/sessions/session-state.ts";
import { SessionViews } from "../../../../../src/gui/frontend/features/sessions/session-views.ts";
import { bindRequests, type HostConnection } from "../../../../../src/protocol/connection.ts";
import type { PromptInput } from "../../../../../src/protocol/session-actions.ts";
import { sessionSnapshot } from "../../../../helpers/snapshot-fixture.ts";
import { useReactFixture } from "../../../helpers/react-fixture.ts";

const render = useReactFixture();
const prompt = (text: string): PromptInput => ({ action: "prompt", text, images: [], files: [], behavior: "steer" });

async function openSession() {
	const open = vi.fn(() => null);
	vi.stubGlobal("open", open);
	const closePanel = vi.fn();
	const pending = Promise.withResolvers<void>();
	const client: Pick<HostConnection, "dispatch" | "query"> = { dispatch: vi.fn(), query: vi.fn() };
	const dispatch = vi.spyOn(client, "dispatch").mockResolvedValue(undefined).mockReturnValueOnce(pending.promise);
	const connection = { connected: true, ...bindRequests(client) };
	const { streamingMessage, liveTools, ...snapshot } = sessionSnapshot();
	const target = { id: snapshot.sessionId, cwd: snapshot.cwd, path: "/sessions/fixture.jsonl" };
	const state: SessionState = {
		state: "ready", target, view: new SessionViews().open(target), dialogs: [], notices: [], stats: undefined, telemetry: undefined,
		snapshot, stream: new SessionStream({ streamingMessage, liveTools }),
	};
	let commands: ReturnType<typeof useSessionCommands> | undefined;
	function View() {
		commands = useSessionCommands(connection, state, closePanel);
		const { auth, session } = commands;
		return auth.auth && session && <AuthBanner auth={auth.auth} url={auth.authUrl} deviceCode={auth.deviceCode}
			send={session.send} error={auth.error} onError={auth.setError} />;
	}
	await render(<View />);
	if (!commands?.session) throw new Error("缺少会话");
	return { send: commands.session.send, receive: commands.auth.receive, dispatch, pending, open, closePanel, target };
}

const github = "https://github.com/login/device";
const radius = "https://radius.example/pair?code=1234";

it.each([
	{ provider: "github-copilot", links: { verificationUri: github }, expected: github },
	{ provider: "radius", links: { verificationUri: "https://radius.example/pair", verificationUriComplete: radius }, expected: radius },
])("$provider 弹窗被拦截后可手动认证，进度更新保留设备码和链接，认证结束后隐藏", async ({ provider, links, expected }) => {
	const { send, receive, pending, open } = await openSession();
	await act(() => { void send({ action: "login", provider, type: "oauth" }); });
	await act(() => receive({ type: "auth", value: { type: "device_code", userCode: "1234", ...links } }));
	await act(() => receive({ type: "auth", value: { type: "progress", message: "Enabling models..." } }));
	expect(open).toHaveBeenCalledOnce();
	expect(document.body.textContent).toContain("1234");
	expect(document.body.textContent).toContain("Enabling models...");
	expect(document.querySelector("a")?.getAttribute("href")).toBe(expected);
	await act(() => receive({ type: "auth", value: null }));
	expect(document.querySelector(".auth-banner")).toBeNull();
	await act(async () => pending.resolve());
});

it("MCP 登录同步预开窗口，期间不重复登录但能发送消息，随后可用 API Key 登录", async () => {
	const { send, dispatch, pending, open, closePanel, target } = await openSession();
	const mcp = prompt("/mcp login demo"), message = prompt("继续");
	const apiKey = { action: "login", provider: "anthropic", type: "api_key" } as const;
	await act(async () => {
		const login = send(mcp);
		expect(open).toHaveBeenCalledOnce();
		const duplicate = send(mcp);
		await send(message);
		expect(dispatch.mock.calls).toEqual([[{ sessionId: target.id, value: mcp }], [{ sessionId: target.id, value: message }]]);
		pending.resolve();
		await Promise.all([login, duplicate]);
		await send(apiKey);
	});
	expect(dispatch).toHaveBeenLastCalledWith({ sessionId: target.id, value: apiKey });
	expect(open).toHaveBeenCalledOnce();
	expect(closePanel).toHaveBeenCalledOnce();
});
