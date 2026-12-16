import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DiscordCoordinatorOutput } from "../../../../../src/harness/integrations/discord-presence/coordinator/output.ts";
import * as rpc from "../../../../../src/harness/integrations/discord-presence/coordinator/transport.ts";
import { coordinatedConfig, FakeTransport } from "../fixtures.ts";

let output: DiscordCoordinatorOutput;
const connections: FakeTransport[] = [];
beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(rpc, "openDiscordRpc").mockImplementation(async (id, onDisconnect) => {
		const transport = new FakeTransport(id, onDisconnect);
		connections.push(transport);
		return transport;
	});
	output = new DiscordCoordinatorOutput(() => {});
});
afterEach(async () => {
	await output.hide();
	connections.length = 0;
	vi.restoreAllMocks();
	vi.useRealTimers();
});

function show(details: string, config = coordinatedConfig()) {
	output.show({ config, activity: { details, instance: false } });
}
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const sent = () => connections.flatMap(connection => connection.activities.map(activity => activity.details));

it("立即发布首个活动，限频期间只发最新活动，回到已展示活动则不重发", async () => {
	show("Idle");
	await advance(0);
	expect(sent()).toEqual(["Idle"]);
	show("Thinking");
	show("Idle");
	await advance(5_000);
	expect(sent()).toEqual(["Idle"]);
	show("Thinking");
	await advance(0);
	show("Reading a.ts");
	show("Reading b.ts");
	await advance(4_999);
	expect(sent()).toEqual(["Idle", "Thinking"]);
	await advance(1);
	expect(sent()).toEqual(["Idle", "Thinking", "Reading b.ts"]);
});

it("重载更新间隔后按新间隔发布；关闭时清空展示并取消等待发送的活动", async () => {
	show("Idle", { ...coordinatedConfig(), updateIntervalMs: 15_000 });
	await advance(0);
	show("Reading a.ts", { ...coordinatedConfig(), updateIntervalMs: 15_000 });
	show("Reading a.ts");
	await advance(4_999);
	expect(sent()).toEqual(["Idle"]);
	await advance(1);
	show("Thinking");
	await output.hide();
	await advance(5_000);
	expect(sent()).toEqual(["Idle", "Reading a.ts"]);
	expect(connections[0]).toMatchObject({ clearCount: 1, closeCount: 1 });
});

it("Discord 未启动时保留最新活动，重试登录成功后发布；再次断线也无需用户触发恢复", async () => {
	vi.mocked(rpc.openDiscordRpc).mockRejectedValueOnce(new Error("Discord unavailable"));
	show("Idle");
	await advance(0);
	expect(output.getStatus()).toBe("disconnected");
	show("Thinking");
	await advance(29_999);
	expect(sent()).toEqual([]);
	await advance(1);
	expect(sent()).toEqual(["Thinking"]);
	const [first] = connections;
	if (!first) throw new Error("未连接 Discord");
	first.onDisconnect(first);
	expect(output.getStatus()).toBe("disconnected");
	await advance(30_000);
	expect(sent()).toEqual(["Thinking", "Thinking"]);
	expect(output.getStatus()).toBe("connected");
});

it("发送失败后丢弃旧连接，重试时发送断线期间的最新活动", async () => {
	show("Idle");
	await advance(0);
	const [first] = connections;
	if (!first) throw new Error("未连接 Discord");
	vi.spyOn(first, "setActivity").mockRejectedValueOnce(new Error("Discord unavailable"));
	show("Thinking");
	await advance(5_000);
	expect(first.closeCount).toBe(1);
	show("Reading main.ts");
	await advance(29_999);
	expect(sent()).toEqual(["Idle"]);
	await advance(1);
	expect(sent()).toEqual(["Idle", "Reading main.ts"]);
});

it("登录期间的活动变化只发送最新值；切换应用时清理旧应用，即使展示内容相同", async () => {
	const login = Promise.withResolvers<void>();
	vi.mocked(rpc.openDiscordRpc).mockImplementationOnce(async (id, onDisconnect) => {
		await login.promise;
		const connection = new FakeTransport(id, onDisconnect);
		connections.push(connection);
		return connection;
	});
	show("Idle");
	await advance(0);
	show("Thinking");
	login.resolve();
	await advance(0);
	expect(sent()).toEqual(["Thinking"]);
	const other = coordinatedConfig("223456789012345678");
	show("Thinking", other);
	await advance(5_000);
	expect(connections[0]).toMatchObject({ clearCount: 1, closeCount: 1 });
	expect(connections[1]).toMatchObject({ applicationId: other.applicationId, activities: [{ details: "Thinking" }] });
});
