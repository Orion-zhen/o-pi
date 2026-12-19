import { join } from "node:path";
import type { OAuthAuth } from "@earendil-works/pi-ai";
import { describe, expect, it, onTestFinished } from "vitest";
import { FileCredentials } from "../../../src/harness/models/auth/credentials.ts";
import { AppHost } from "../../../src/host/app-host.ts";
import { dispatchCurrent } from "../current-session.ts";
import { disableBackground, recordEvents, singleDialog, useHostHome } from "../fixtures.ts";
import { readDialogs } from "../read-snapshot.ts";

const temp = useHostHome("opi-login-");
const credential = { type: "oauth" as const, access: "token", refresh: "refresh", expires: Date.now() + 3600000 };

async function setup(authorize: OAuthAuth["login"]) {
	await disableBackground(temp.agentDir);
	const host = new AppHost();
	onTestFinished(() => host.dispose());
	const client = host.createClient();
	await host.start(temp.path);
	const models = client.selected?.interactive?.runtime.session.modelRuntime;
	if (!models) throw new Error("缺少模型目录");
	models.collection.setProvider({
		id: "test", name: "Test", getModels: () => [],
		auth: { oauth: { name: "Test OAuth", login: authorize, refresh: async () => credential, toAuth: async () => ({ apiKey: "token" }) } },
		stream: () => { throw new Error("本测试不调用模型"); },
		streamSimple: () => { throw new Error("本测试不调用模型"); },
	});
	const credentials = new FileCredentials(join(temp.agentDir, "auth.json"));
	const events = recordEvents(client);
	const pending = dispatchCurrent(client, { action: "login", provider: "test", type: "oauth" });
	return { client, credentials, events, pending };
}

describe("使用 pi-ai 原生登录流程", () => {
	it.each(["browser", null])("选择 OAuth 登录方式或取消：%s", async value => {
		const { client, credentials, pending } = await setup(async interaction => {
			const method = await interaction.prompt({ type: "select", message: "选择登录方式", options: [
				{ id: "browser", label: "Browser login" }, { id: "copy_code", label: "Copy code login" },
			] });
			expect(method).toBe("browser");
			return credential;
		});
		const dialog = await singleDialog(client);
		expect(dialog).toMatchObject({ kind: "select", options: [
			{ label: "Browser login [browser]", value: "browser" }, { label: "Copy code login [copy_code]", value: "copy_code" },
		] });
		await dispatchCurrent(client, { action: "dialog", id: dialog.id, value });
		await pending;
		expect(await credentials.read("test")).toEqual(value ? credential : undefined);
		expect(readDialogs(client)).toEqual([]);
	});

	it.each(["回调完成", "用户取消"])("OAuth %s 后关闭备用输入，仅成功时保存凭据并通知", async result => {
		const callback = Promise.withResolvers<void>();
		const { client, credentials, events, pending } = await setup(async interaction => {
			const manual = new AbortController();
			interaction.notify({ type: "auth_url", url: "https://example.com/oauth" });
			const input = interaction.prompt({ type: "manual_code", message: "Redirect URL", signal: manual.signal });
			await Promise.race([input, callback.promise]);
			manual.abort();
			await input.catch(() => undefined);
			return credential;
		});
		expect(await singleDialog(client)).toMatchObject({ kind: "input", title: "Redirect URL" });
		const success = result === "回调完成";
		if (success) callback.resolve();
		else await dispatchCurrent(client, { action: "cancelLogin" });
		await pending;
		expect(readDialogs(client)).toEqual([]);
		expect(await credentials.read("test")).toEqual(success ? credential : undefined);
		expect(events.filter(event => event.type === "feedback")).toEqual(success ? [{ type: "feedback", message: "已连接 test", tone: "success" }] : []);
	});

	it("提供方登录失败原样交给调用方呈现", async () => {
		const failure = new Error("认证服务不可用");
		const { pending } = await setup(async () => { throw failure; });
		await expect(pending).rejects.toBe(failure);
	});
});
