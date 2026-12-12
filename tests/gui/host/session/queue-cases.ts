import { readDialogs, readSnapshot } from "../read-snapshot.ts";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { GuiClient } from "../../../../src/gui/host/client.ts";
import type { GuiHostEvent } from "../../../../src/gui/shared/protocol/events.ts";
import type { GuiSnapshot } from "../../../../src/gui/shared/protocol/state.ts";
import { SessionViews } from "../../../../src/gui/frontend/features/sessions/session-views.ts";
import { GuiReceiver } from "../../../../src/gui/shared/protocol/sync.ts";
import { dispatchCurrent } from "../current-session.ts";

export function queueTests(context: () => { host: GuiClient; agentDir: string }) {
	describe("GUI 消息队列同步", () => {
		it.each([false, true])("普通停止取回队列、保留最新草稿且仅回填发起客户端，queued=%s", async (queued) => {
			const { host, agentDir } = context();
			await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
			const id = readSnapshot(host).sessionId;
			const views = new SessionViews();
			if (!host.selected) throw new Error("缺少发起会话");
			const view = views.open({ id, path: host.selected.file });
			views.writeText(id, "当前草稿");
			const restored: GuiHostEvent[] = [];
			const unsubscribe = host.subscribe((event) => {
				if (event.type !== "editor") return;
				restored.push(event);
				views.writeText(event.sessionId, event.text, event.mode);
			});
			const other = host.host.createClient();
			await other.dispatch({ action: "openSession", id }, null);
			const otherEvents: GuiHostEvent[] = [];
			other.subscribe((event) => otherEvents.push(event));
			const task = dispatchCurrent(host, { action: "prompt", text: "读取文件并写入结果", images: [], files: [], behavior: "followUp" });
			try {
				await expect.poll(() => readDialogs(host).length).toBe(1);
				if (queued) {
					await dispatchCurrent(host, { action: "prompt", text: "下一条跟进", images: [], files: [], behavior: "followUp" });
					await dispatchCurrent(host, { action: "prompt", text: "第一条引导", images: [], files: [], behavior: "steer" });
					await dispatchCurrent(host, { action: "prompt", text: "第二条引导", images: [], files: [], behavior: "steer" });
				}
				await dispatchCurrent(host, { action: "abort" });
				await task;
				expect(readSnapshot(host)).toMatchObject({ running: false, compacting: false,
					queue: { steering: [], followUp: [] } });
				expect(readSnapshot(host).messages.filter((message) => message.role === "user")).toHaveLength(1);
				const text = "第一条引导\n\n第二条引导\n\n下一条跟进";
				expect(restored).toEqual(queued ? [{ type: "editor", sessionId: id, text, mode: "prepend" }] : []);
				const expected = queued ? `${text}\n\n当前草稿` : "当前草稿";
				expect(view.draft.text).toBe(expected);
				expect(otherEvents.filter((event) => event.type === "editor")).toEqual([]);
			} finally {
				unsubscribe();
				other.close();
				await dispatchCurrent(host, { action: "abort" });
				await task;
			}
		});

		it("同文消息入队具有独立身份，增量同步和清空不改变旧快照", async () => {
			const { host, agentDir } = context();
			await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
			const receiver = new GuiReceiver();
			const received: GuiSnapshot[] = [];
			const connection = host.connect((delivery) => {
				if (delivery.kind !== "frame") return;
				for (const event of structuredClone(delivery).events) {
					const value = receiver.accept(event);
					if (value.type === "snapshot" && value.value) received.push(value.value);
				}
				connection.acknowledge(delivery.id);
			});
			const task = dispatchCurrent(host, { action: "prompt", text: "读取文件并写入结果", images: [], files: [], behavior: "followUp" });
			try {
				await expect.poll(() => readDialogs(host).length).toBe(1);
				const initial = readSnapshot(host);
				await dispatchCurrent(host, { action: "prompt", text: "第一条引导", images: [], files: [], behavior: "steer" });
				const firstMessage = { id: expect.any(Number), text: "第一条引导" };
				await expect.poll(() => received.at(-1)?.queue).toEqual({ steering: [firstMessage], followUp: [] });
				const first = readSnapshot(host);
				await dispatchCurrent(host, { action: "prompt", text: "第一条引导", images: [], files: [], behavior: "steer" });
				await dispatchCurrent(host, { action: "prompt", text: "跟进消息", images: [], files: [], behavior: "followUp" });
				const queued = { steering: [first.queue.steering[0], firstMessage], followUp: [{ id: expect.any(Number), text: "跟进消息" }] };
				await expect.poll(() => received.at(-1)?.queue).toEqual(queued);
				const beforeClear = readSnapshot(host);
				expect(new Set(beforeClear.queue.steering.map(item => item.id)).size).toBe(2);
				await dispatchCurrent(host, { action: "clearQueue" });
				await expect.poll(() => received.at(-1)?.queue).toEqual({ steering: [], followUp: [] });
				expect(initial.queue).toEqual({ steering: [], followUp: [] });
				expect(first.queue).toEqual({ steering: [firstMessage], followUp: [] });
				expect(beforeClear.queue).toEqual(queued);
			} finally {
				connection.close();
				await dispatchCurrent(host, { action: "abort" });
				await task;
			}
		});
	});
}
