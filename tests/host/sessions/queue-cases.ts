import { readDialogs, readSnapshot } from "../read-snapshot.ts";
import { writeFile } from "node:fs/promises";
import { createCanvas } from "@napi-rs/canvas";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AppClient } from "../../../src/host/client.ts";
import type { HostEvent } from "../../../src/protocol/events.ts";
import { editDraft } from "../../../src/client/draft.ts";
import { dispatchCurrent } from "../current-session.ts";

export function queueTests(context: () => { host: AppClient; agentDir: string }) {
	describe("消息队列同步", () => {
		it("暂停时按引导、跟进顺序退回纯图片消息，快照不携带图片数据", async () => {
			const { host, agentDir } = context();
			await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
			const edits: HostEvent[] = [];
			const unsubscribe = host.subscribe(event => { if (event.type === "editor") edits.push(event); });
			const images = [1, 2].map(size => ({ data: createCanvas(size, size).toBuffer("image/png").toString("base64"), mimeType: "image/png" as const }));
			const task = dispatchCurrent(host, { action: "prompt", text: "读取文件并写入结果", images: [], files: [], behavior: "followUp" });
			try {
				await expect.poll(() => readDialogs(host).length).toBe(1);
				await dispatchCurrent(host, { action: "prompt", text: "", images: images.slice(1), files: [], behavior: "followUp" });
				await dispatchCurrent(host, { action: "prompt", text: "", images: images.slice(0, 1), files: [], behavior: "steer" });
				const { queue, sessionId } = readSnapshot(host);
				for (const image of images) expect(JSON.stringify(queue)).not.toContain(image.data);
				await dispatchCurrent(host, { action: "pause" });
				await task;
				expect(edits).toEqual([{ type: "editor", sessionId, mode: "prepend", text: "", images }]);
			} finally {
				unsubscribe();
				await dispatchCurrent(host, { action: "abort" });
				await task;
			}
		});

		it.each([false, true])("普通停止取回队列、保留最新草稿且仅回填发起客户端，queued=%s", async (queued) => {
			const { host, agentDir } = context();
			await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
			const id = readSnapshot(host).sessionId;
			let draft = "当前草稿";
			const restored: HostEvent[] = [];
			const unsubscribe = host.subscribe((event) => {
				if (event.type !== "editor") return;
				restored.push(event);
				draft = editDraft(draft, event.text, event.mode);
			});
			const other = host.host.createClient();
			await other.dispatch({ action: "openSession", id }, null);
			const otherEvents: HostEvent[] = [];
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
				expect(draft).toBe(expected);
				expect(otherEvents.filter((event) => event.type === "editor")).toEqual([]);
			} finally {
				unsubscribe();
				other.close();
				await dispatchCurrent(host, { action: "abort" });
				await task;
			}
		});
	});
}
