import { SessionManager } from "../../../../../src/harness/session/history/manager.ts";
import { assistant } from "../../../../helpers/transcript-fixtures.ts";
import { describe, expect, it } from "vitest";
import type { AppClient } from "../../../../../src/harness/runtime/host/client.ts";
import type { ModelRequest, ModelResponse } from "../../../../helpers/model-server.ts";
import { deferred } from "../../../../helpers/async.ts";
import { prompt } from "../../../../helpers/session-fixture.ts";
import { readSnapshot } from "../read-snapshot.ts";
import { dispatchCurrent } from "../current-session.ts";

export function compactionTests(context: () => {
	host: AppClient;
	cwd: string;
	requests: ModelRequest[];
	setSummaryReply: (reply: () => Promise<ModelResponse>) => void;
}) {
	describe("上下文压缩", () => {
		it("指定模型连续压缩后，主会话保留一份文件清单", async () => {
			const { host, requests } = context();
			await dispatchCurrent(host, { action: "settings", changes: {
				"compaction.keep_recent_tokens": 1, "compaction.model": "gui-fixture/third", "compaction.thinking_level": "high",
			} });
			await dispatchCurrent(host, { action: "reload" });
			await dispatchCurrent(host, prompt("读取 input.txt 并写入 output.txt"));
			await dispatchCurrent(host, { action: "compact", instructions: "保留文件路径" });
			expect(requests.at(-1)).toMatchObject({ model: "third", reasoning_effort: "high" });
			await dispatchCurrent(host, prompt("检查输出"));
			expect(requests.at(-1)?.model).toBe("test");
			await dispatchCurrent(host, { action: "compact", instructions: "" });
			const summary = readSnapshot(host).messages.find(message => message.role === "compactionSummary")?.summary;
			expect(summary?.match(/<read-files>/g)).toHaveLength(1);
			expect(summary).toContain("<read-files>\ninput.txt\n</read-files>");
			expect(summary).toContain("<modified-files>\noutput.txt\n</modified-files>");
		});

		it("压缩模型不存在时报错，不回退到主模型，也不影响分支摘要", async () => {
			const { host, requests } = context();
			await dispatchCurrent(host, { action: "settings", changes: { "compaction.keep_recent_tokens": 1, "compaction.model": "missing/model" } });
			await dispatchCurrent(host, prompt("第一轮"));
			const entryId = readSnapshot(host).leafId;
			if (!entryId) throw new Error("缺少分支起点");
			await dispatchCurrent(host, prompt("第二轮"));
			const before = requests.length;
			await expect(dispatchCurrent(host, { action: "compact", instructions: "" })).rejects.toThrow("missing/model");
			expect(requests).toHaveLength(before);
			expect(readSnapshot(host).compacting).toBe(false);
			await dispatchCurrent(host, { action: "navigate", entryId, summarize: true });
			expect(requests.slice(before)).toMatchObject([{ model: "test" }]);
		});

		it("恢复接近上下文上限的历史后继续对话会自动压缩，摘要进入历史", async () => {
			const { host, cwd, requests, setSummaryReply } = context();
			const manager = SessionManager.create(cwd);
			for (const text of ["第一轮", "第二轮"]) {
				manager.appendMessage({ role: "user", content: text, timestamp: Date.now() });
				const reply = assistant([{ type: "text", text: "已处理" }], "stop");
				manager.appendMessage({ ...reply, provider: "gui-fixture", timestamp: Date.now(), usage: { ...reply.usage, input: 120000, totalTokens: 120001 } });
			}
			const file = manager.getSessionFile();
			await host.dispatch({ action: "openSession", path: file }, null);
			await dispatchCurrent(host, { action: "settings", changes: { "compaction.enabled": true, "compaction.keep_recent_tokens": 1, "compaction.model": "gui-fixture/third" } });
			const summary = deferred<ModelResponse>();
			setSummaryReply(() => summary.promise);
			const task = dispatchCurrent(host, prompt("继续处理"));
			try {
				await expect.poll(() => readSnapshot(host).compacting).toEqual({ kind: "compaction", retry: null });
			} finally { summary.resolve({ text: "已完成文件检查" }); await task; }
			await expect.poll(() => readSnapshot(host).compacting).toBe(false);
			expect(requests.find(request => !request.tools)).toMatchObject({ model: "third", reasoning_effort: "low" });
			expect(requests.at(-1)?.model).toBe("test");
			expect(readSnapshot(host).entries).toContainEqual(expect.objectContaining({ type: "compaction" }));
			expect(JSON.stringify(readSnapshot(host).messages)).toContain("已完成文件检查");
		});
	});
}
