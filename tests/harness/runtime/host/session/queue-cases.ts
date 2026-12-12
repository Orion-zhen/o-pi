import { readDialogs, readSnapshot } from "../read-snapshot.ts";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AppClient } from "../../../../../src/harness/runtime/host/client.ts";
import type { HostEvent } from "../../../../../src/harness/runtime/presentation/protocol/events.ts";
import { editDraft } from "../../../../../src/harness/runtime/presentation/draft.ts";
import { dispatchCurrent } from "../current-session.ts";

export function queueTests(context: () => { host: AppClient; agentDir: string }) {
	describe("消息队列同步", () => {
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
