import { type OAuthAuth, type ProviderAuth } from "@earendil-works/pi-ai";
import { describe, expect, it, onTestFinished } from "vitest";
import { openInteractiveSessionForTest } from "../../../../helpers/interactive.ts";
import { loginPresentation } from "../../../../../src/harness/runtime/host/session/login.ts";
import { SessionDialogs } from "../../../../../src/harness/runtime/host/session/dialogs.ts";
import type { HostEvent } from "../../../../../src/harness/runtime/presentation/protocol/events.ts";
import { deferred } from "../../../../helpers/async.ts";
import { FileCredentials } from "../../../../../src/harness/models/auth/credentials.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../../helpers/lifecycle.ts";
import { join } from "node:path";

const temp = useTempDir("opi-login-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");

const credential = { type: "oauth" as const, access: "token", refresh: "refresh", expires: Date.now() + 3600000 };
const oauth = (login: OAuthAuth["login"]): ProviderAuth => ({ oauth: {
	name: "Test OAuth", login, refresh: async () => credential, toAuth: async () => ({ apiKey: "token" }),
} });

async function setup(auth: ProviderAuth) {
	setTestHome(temp.path);
	process.env.PI_OFFLINE = "1";
	const agentDir = process.env.PI_CODING_AGENT_DIR = join(temp.path, "agent");
	const credentials = new FileCredentials(join(agentDir, "auth.json"));
	const events: HostEvent[] = [];
	const emit = (event: HostEvent) => { events.push(event); };
	const dialogs = new SessionDialogs(emit, () => 0);
	const session = await openInteractiveSessionForTest(temp.path, { auth: loginPresentation(dialogs, emit) });
	onTestFinished(() => session.dispose());
	session.runtime.session.modelRuntime.collection.setProvider({
		id: "test", name: "Test", auth, getModels: () => [],
		stream: () => { throw new Error("本测试不调用模型"); },
		streamSimple: () => { throw new Error("本测试不调用模型"); },
	});
	const login = () => session.dispatch({ action: "login", provider: "test", type: auth.oauth ? "oauth" : "api_key" });
	return { login, session, credentials, events, dialogs };
}

describe("使用 pi-ai 原生登录流程", () => {
	it.each(["browser", null])("选择 OAuth 登录方式或取消：%s", async (value) => {
		const ready = deferred<void>();
		const { login, credentials, dialogs } = await setup(oauth(async (interaction) => {
			const pending = interaction.prompt({ type: "select", message: "选择登录方式", options: [
				{ id: "browser", label: "Browser login" }, { id: "copy_code", label: "Copy code login" },
			] });
			ready.resolve();
			expect(await pending).toBe("browser");
			return credential;
		}));
		const pending = login();
		await ready.promise;
		const [dialog] = dialogs.list();
		if (dialog?.kind !== "select") throw new Error("缺少登录方式选择");
		expect(dialog.options).toEqual([{ label: "Browser login [browser]", value: "browser" }, { label: "Copy code login [copy_code]", value: "copy_code" }]);
		dialogs.respond({ id: dialog.id, value });
		await pending;
		expect(await credentials.read("test")).toEqual(value ? credential : undefined);
		expect(dialogs.list()).toEqual([]);
	});

	it("浏览器回调完成后，pi-ai 关闭备用输入并保存凭据", async () => {
		const callback = deferred<void>();
		const ready = deferred<void>();
		const { login, credentials, dialogs, events } = await setup(oauth(async (interaction) => {
			const manual = new AbortController();
			interaction.notify({ type: "auth_url", url: "https://example.com/oauth" });
			const pending = interaction.prompt({ type: "manual_code", message: "Redirect URL", signal: manual.signal }).catch(() => undefined);
			ready.resolve();
			await callback.promise;
			manual.abort();
			await pending;
			return credential;
		}));
		const pending = login();
		await ready.promise;
		callback.resolve();
		await pending;
		expect(dialogs.list()).toEqual([]);
		expect(await credentials.read("test")).toEqual(credential);
		expect(events).toContainEqual({ type: "feedback", message: "已连接 test", tone: "success" });
	});

	it("取消登录会关闭对话框，不保存凭据或发送成功反馈", async () => {
		const ready = deferred<void>();
		const { login, session, credentials, dialogs, events } = await setup(oauth(async (interaction) => {
			const pending = interaction.prompt({ type: "manual_code", message: "Redirect URL" });
			ready.resolve();
			await pending;
			return credential;
		}));
		const pending = login();
		await ready.promise;
		await session.dispatch({ action: "cancelLogin" });
		await pending;
		expect(dialogs.list()).toEqual([]);
		expect(await credentials.read("test")).toBeUndefined();
		expect(events.some((event) => event.type === "feedback")).toBe(false);
	});

	it("取消凭据输入终止 pi-ai 登录，重试保存凭据但不重复通知", async () => {
		const { login, credentials, dialogs, events } = await setup({ apiKey: {
			name: "Test API Key", login: async (interaction) => ({ type: "api_key", key: await interaction.prompt({ type: "secret", message: "API Key" }) }),
			resolve: async () => undefined,
		} });
		const pending = login();
		await expect.poll(() => dialogs.list().length).toBe(1);
		const dialog = dialogs.list()[0];
		if (!dialog) throw new Error("缺少凭据输入");
		dialogs.respond({ id: dialog.id, value: null });
		await pending;
		expect(await credentials.read("test")).toBeUndefined();
		const retry = login();
		await expect.poll(() => dialogs.list().length).toBe(1);
		const input = dialogs.list()[0];
		if (!input) throw new Error("缺少重试凭据输入");
		dialogs.respond({ id: input.id, value: "secret" });
		await retry;
		expect(await credentials.read("test")).toEqual({ type: "api_key", key: "secret" });
		expect(events.some((event) => event.type === "feedback")).toBe(false);
	});

	it("提供方登录失败原样交给调用方呈现", async () => {
		const failure = new Error("认证服务不可用");
		const { login } = await setup(oauth(async () => { throw failure; }));
		await expect(login()).rejects.toBe(failure);
	});
});
