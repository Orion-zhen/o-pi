import { useHostHome } from "./fixtures.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppHost } from "../../src/host/app-host.ts";
import { piUpdateNotice } from "../../src/harness/integrations/pi-update.ts";
import type { HostEvent } from "../../src/protocol/events.ts";
import { writeConfigs } from "../helpers/configs.ts";
import { dispatchCurrent } from "./current-session.ts";

vi.mock("@earendil-works/pi-agent-core/package.json", () => ({
	default: { name: "@earendil-works/pi-agent-core", version: "2.9.3" },
}));

const temp = useHostHome("opi-pi-update-");
let host: AppHost;
let agent: string;

beforeEach(async () => {
	delete process.env.PI_OFFLINE;
	agent = temp.agentDir;
	await writeConfigs(agent, { resources: { default_project_trust: "never" } });
	host = new AppHost();
});
afterEach(async () => {
	await host.dispose();
	vi.restoreAllMocks();
});

function mockRegistry(response: Promise<Response>) {
	const registry = vi.fn(() => response);
	vi.spyOn(globalThis, "fetch").mockImplementation(async url =>
		decodeURIComponent(String(url)) === "https://registry.npmjs.org/@earendil-works/pi-agent-core/latest"
			? registry() : Response.json([]));
	return registry;
}

function connect(events: HostEvent[]) {
	const client = host.createClient();
	const connection = client.connect(event => {
		if (event.type === "notification") throw new Error("不应发送系统通知");
		if (event.type === "feedback") events.push(event);
	});
	connection.attend({ focused: true, destination: null });
	return client;
}

it.each([true, false])("启动只检查一次 Pi SDK，前台收到一次 Toast，提前连接=%s", async early => {
	const response = Promise.withResolvers<Response>();
	const registry = mockRegistry(response.promise);
	const events: HostEvent[] = [];
	const client = early ? connect(events) : undefined;
	await host.start(temp.path);
	await expect.poll(() => registry.mock.calls.length).toBe(1);
	response.resolve(Response.json({ version: "2.10.0" }));
	if (!early) await new Promise(resolve => setImmediate(resolve));
	const active = client ?? connect(events);
	const toast = { type: "feedback", tone: "info", message: "Pi SDK 有新版本：2.10.0" };
	await expect.poll(() => events).toEqual([toast]);
	connect(events);
	await dispatchCurrent(active, { action: "reload" });
	await dispatchCurrent(active, { action: "new" });
	expect(registry).toHaveBeenCalledTimes(1);
	expect(events).toEqual([toast]);
});

it.each(["关闭开关", "离线"])("%s时启动不请求 Pi SDK 版本", async mode => {
	if (mode === "离线") process.env.PI_OFFLINE = "1";
	else await writeConfigs(agent, { notices: { pi_sdk_update: false } });
	const registry = mockRegistry(Promise.resolve(Response.json({ version: "100.0.0" })));
	await host.start(temp.path);
	expect(registry).not.toHaveBeenCalled();
});

it.each(["2.9.3", "2.9.2", "3.0.0-beta.1", "invalid"])("不提示相同、旧版或非稳定版本 %s", async version => {
	const registry = mockRegistry(Promise.resolve(Response.json({ version })));
	expect(await piUpdateNotice(host.signal)).toBeUndefined();
	expect(registry).toHaveBeenCalledOnce();
});

it("版本请求失败时静默跳过", async () => {
	const request = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
	expect(await piUpdateNotice(host.signal)).toBeUndefined();
	expect(request).toHaveBeenCalledOnce();
});
