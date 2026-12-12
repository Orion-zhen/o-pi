import { readSnapshot } from "../read-snapshot.ts";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { GuiClient } from "../../../../src/gui/host/client.ts";
import type { GuiHostEvent } from "../../../../src/gui/shared/protocol/events.ts";
import { preserveEnv } from "../../../helpers/lifecycle.ts";
import { prompt } from "../../helpers/session-fixture.ts";
import { dispatchCurrent } from "../current-session.ts";

function connect(client: GuiClient) {
	const events: GuiHostEvent[] = [];
	const connection = client.connect((delivery) => {
		if (delivery.kind === "notification") events.push({ type: "notification", value: delivery.value });
		else {
			for (const event of delivery.events) if (event.type === "sessionAttention") events.push(event);
			connection.acknowledge(delivery.id);
		}
	});
	return {
		events, close: connection.close,
		attend: (focused: boolean, destination: string | null = "web:browser") => connection.attend({ focused, destination }),
	};
}

export function notificationTests(context: () => { host: GuiClient; agentDir: string }) {
	describe("会话提醒", () => {
		preserveEnv("OPI_NO_NOTIFICATIONS");
		beforeEach(async () => {
			delete process.env.OPI_NO_NOTIFICATIONS;
			const { host, agentDir } = context();
			await writeFile(path.join(agentDir, "configs", "notices.jsonc"), JSON.stringify({
				completed: { enabled: true, silent: true }, approval: { enabled: true },
			}));
			await dispatchCurrent(host, { action: "reload" });
		});

		it("重载后按用户配置控制完成提醒和声音", async () => {
			const { host, agentDir } = context();
			const file = path.join(agentDir, "configs", "notices.jsonc");
			const connection = connect(host);
			connection.attend(false);
			try {
				await writeFile(file, '{"completed":{"enabled":false}}');
				await dispatchCurrent(host, { action: "reload" });
				await dispatchCurrent(host, prompt("关闭完成通知"));
				expect(connection.events).toEqual([]);
				await writeFile(file, '{"completed":{"enabled":true,"silent":false}}');
				await dispatchCurrent(host, { action: "reload" });
				await dispatchCurrent(host, prompt("恢复完成通知"));
				expect(connection.events).toEqual([{ type: "notification", value: expect.objectContaining({ kind: "completed", silent: false }) }]);
			} finally { connection.close(); }
		});

		it("查看当前会话时静默，查看其他会话无需系统权限即可收到 Toast，失焦后只发系统通知", async () => {
			const { host } = context();
			const connection = connect(host);
			const id = readSnapshot(host).sessionId;
			connection.attend(true, null);
			await host.dispatch(prompt("检查构建"), id);
			expect(connection.events).toEqual([]);
			await dispatchCurrent(host, { action: "new" });
			await host.dispatch(prompt("继续检查"), id);
			const value = { kind: "completed", silent: true, sessionId: id, name: undefined, firstMessage: "检查构建" };
			expect(connection.events.splice(0)).toEqual([{ type: "sessionAttention", value }]);
			connection.attend(false);
			await host.dispatch(prompt("总结结果"), id);
			expect(connection.events).toEqual([{ type: "notification", value }]);
			connection.close();
		});

		it("任一窗口在前台就抑制，断连后同浏览器多标签只投递一次", async () => {
			const { host } = context();
			const id = readSnapshot(host).sessionId;
			const second = host.host.createClient();
			const third = host.host.createClient();
			const connections = [host, second, third].map(connect);
			try {
				await second.dispatch({ action: "openSession", id }, null);
				await third.dispatch({ action: "openSession", id }, null);
				connections.forEach((connection, index) => connection.attend(index === 1));
				await dispatchCurrent(host, prompt("被另一窗口查看"));
				expect(connections.flatMap((connection) => connection.events)).toEqual([]);
				await second.dispatch({ action: "new" }, id);
				await dispatchCurrent(host, prompt("另一标签页查看不同会话"));
				expect(connections.map((connection) => connection.events.splice(0))).toEqual([
					[], [{ type: "sessionAttention", value: expect.objectContaining({ sessionId: id, kind: "completed" }) }], [],
				]);
				connections[1]?.close();
				await dispatchCurrent(host, { action: "rename", name: "通知测试" });
				await dispatchCurrent(host, prompt("所有窗口失焦"));
				expect(connections.flatMap((connection) => connection.events)).toEqual([
					{ type: "notification", value: expect.objectContaining({ name: "通知测试", sessionId: id, kind: "completed" }) },
				]);
				process.env.OPI_NO_NOTIFICATIONS = "1";
				await dispatchCurrent(host, prompt("禁用通知"));
				expect(connections.flatMap((connection) => connection.events)).toHaveLength(1);
			} finally {
				for (const connection of connections) connection.close();
				second.close(); third.close();
			}
		});

		it("其他会话请求审批时提醒前台窗口，取消后不发完成通知", async () => {
			const { host, agentDir } = context();
			await dispatchCurrent(host, prompt("后台写文件"));
			await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
			const id = readSnapshot(host).sessionId;
			await dispatchCurrent(host, { action: "new" });
			const connection = connect(host);
			connection.attend(true);
			const task = host.dispatch(prompt("后台写文件"), id);
			try {
				await expect.poll(() => connection.events).toEqual([
					{ type: "sessionAttention", value: expect.objectContaining({ kind: "approval", sessionId: id, toolName: "write", firstMessage: "后台写文件" }) },
				]);
			} finally { await host.dispatch({ action: "abort" }, id); await task; connection.close(); }
			expect(connection.events).toHaveLength(1);
		});
	});
}
