import { agentDir, api, askBeforeWrite, dispatch, host, newSession, reload, send, snapshot } from "../app-fixture.ts";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { AppClient } from "../../../src/host/client.ts";
import { bindRequests } from "../../../src/protocol/connection.ts";
import type { HostEvent } from "../../../src/protocol/events.ts";
import { preserveEnv } from "../../helpers/lifecycle.ts";
import { prompt } from "../../helpers/session-fixture.ts";

function connect(client: AppClient) {
	const events: HostEvent[] = [];
	const connection = client.connect(event => {
		if (event.type === "notification" || event.type === "sessionAttention") events.push(event);
	});
	return {
		events, close: connection.close,
		attend: (focused: boolean, destination: string | null = "web:browser") => connection.attend({ focused, destination }),
	};
}

describe("会话提醒", () => {
	preserveEnv("OPI_NO_NOTIFICATIONS");
	beforeEach(async () => {
		delete process.env.OPI_NO_NOTIFICATIONS;
		await writeFile(path.join(agentDir, "configs", "notices.jsonc"), JSON.stringify({
			completed: { enabled: true, silent: true }, approval: { enabled: true },
		}));
		await reload();
	});

	it("重载后按用户配置控制完成提醒和声音", async () => {
		const file = path.join(agentDir, "configs", "notices.jsonc");
		const connection = connect(host);
		connection.attend(false);
		try {
			await writeFile(file, '{"completed":{"enabled":false}}');
			await reload();
			await send("关闭完成通知");
			expect(connection.events).toEqual([]);
			await writeFile(file, '{"completed":{"enabled":true,"silent":false}}');
			await reload();
			await send("恢复完成通知");
			expect(connection.events).toEqual([{ type: "notification", value: expect.objectContaining({ kind: "completed", silent: false }) }]);
		} finally { connection.close(); }
	});

	it("查看当前会话时静默，查看其他会话无需系统权限即可收到 Toast，失焦后只发系统通知", async () => {
		const old = connect(host);
		const connection = connect(host);
		const id = snapshot().sessionId;
		const session = api.session(id);
		connection.attend(true, null);
		old.attend(false);
		await session.dispatch(prompt("检查构建"));
		expect(connection.events).toEqual([]);
		await newSession();
		await session.dispatch(prompt("继续检查"));
		const value = { kind: "completed", silent: true, sessionId: id, name: undefined, firstMessage: "检查构建" };
		expect(connection.events.splice(0)).toEqual([{ type: "sessionAttention", value }]);
		connection.attend(false);
		await session.dispatch(prompt("总结结果"));
		expect(connection.events).toEqual([{ type: "notification", value }]);
		connection.close();
	});

	it("任一窗口在前台就抑制，断连后同浏览器多标签只投递一次", async () => {
		const id = snapshot().sessionId;
		const second = host.host.createClient();
		const third = host.host.createClient();
		const connections = [host, second, third].map(connect);
		try {
			const secondApi = bindRequests(second);
			await secondApi.global.dispatch({ action: "openSession", id });
			await bindRequests(third).global.dispatch({ action: "openSession", id });
			connections.forEach((connection, index) => connection.attend(index === 1));
			await send("被另一窗口查看");
			expect(connections.flatMap((connection) => connection.events)).toEqual([]);
			await secondApi.session(id).dispatch({ action: "new" });
			await send("另一标签页查看不同会话");
			expect(connections.map((connection) => connection.events.splice(0))).toEqual([
				[], [{ type: "sessionAttention", value: expect.objectContaining({ sessionId: id, kind: "completed" }) }], [],
			]);
			connections[1]?.close();
			await dispatch({ action: "rename", name: "通知测试" });
			await send("所有窗口失焦");
			expect(connections.flatMap((connection) => connection.events)).toEqual([
				{ type: "notification", value: expect.objectContaining({ name: "通知测试", sessionId: id, kind: "completed" }) },
			]);
			process.env.OPI_NO_NOTIFICATIONS = "1";
			await send("禁用通知");
			expect(connections.flatMap((connection) => connection.events)).toHaveLength(1);
		} finally {
			for (const connection of connections) connection.close();
			second.close(); third.close();
		}
	});

	it("其他会话请求审批时提醒前台窗口，取消后不发完成通知", async () => {
		await send("后台写文件");
		await askBeforeWrite();
		const id = snapshot().sessionId;
		const session = api.session(id);
		await newSession();
		const connection = connect(host);
		connection.attend(true);
		const task = session.dispatch(prompt("后台写文件"));
		try {
			await expect.poll(() => connection.events).toEqual([
				{ type: "sessionAttention", value: expect.objectContaining({ kind: "approval", sessionId: id, toolName: "write", firstMessage: "后台写文件" }) },
			]);
		} finally { await session.dispatch({ action: "abort" }); await task; connection.close(); }
		expect(connection.events).toHaveLength(1);
	});
});
