import { cwd, requests, replies, snapshot, send, openSession, dispatch, reload } from "../app-fixture.ts";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { assistant } from "../../helpers/transcript-fixtures.ts";
import { describe, expect, it } from "vitest";
import type { ModelResponse } from "../../helpers/model-server.ts";

describe("上下文压缩", () => {
	it("指定模型连续压缩后，主会话保留一份文件清单", async () => {
		await dispatch({ action: "settings", changes: {
			"compaction.keep_recent_tokens": 1, "compaction.model": "gui-fixture/third", "compaction.thinking_level": "high",
		} });
		await reload();
		await send("读取 input.txt 并写入 output.txt");
		await send("/compact 保留文件路径");
		expect(requests.at(-1)).toMatchObject({ model: "third", reasoning_effort: "high" });
		await send("检查输出");
		expect(requests.at(-1)?.model).toBe("test");
		await dispatch({ action: "compact", instructions: "" });
		const summary = snapshot().messages.find(message => message.role === "compactionSummary")?.summary;
		expect(summary?.match(/<read-files>/g)).toHaveLength(1);
		expect(summary).toContain("<read-files>\ninput.txt\n</read-files>");
		expect(summary).toContain("<modified-files>\noutput.txt\n</modified-files>");
	});

	it("压缩模型不存在时报错，不回退到主模型，也不影响分支摘要", async () => {
		await dispatch({ action: "settings", changes: { "compaction.keep_recent_tokens": 1, "compaction.model": "missing/model" } });
		await send("第一轮");
		const entryId = snapshot().leafId;
		if (!entryId) throw new Error("缺少分支起点");
		await send("第二轮");
		const before = requests.length;
		await expect(dispatch({ action: "compact", instructions: "" })).rejects.toThrow("missing/model");
		expect(requests).toHaveLength(before);
		expect(snapshot().compacting).toBe(false);
		await dispatch({ action: "navigate", entryId, summarize: true });
		expect(requests.slice(before)).toMatchObject([{ model: "test" }]);
	});

	it("恢复接近上下文上限的历史后继续对话会自动压缩，摘要进入历史", async () => {
		const manager = SessionManager.create(cwd);
		for (const text of ["第一轮", "第二轮"]) {
			manager.appendMessage({ role: "user", content: text, timestamp: Date.now() });
			const reply = assistant([{ type: "text", text: "已处理" }], "stop");
			manager.appendMessage({ ...reply, provider: "gui-fixture", timestamp: Date.now(), usage: { ...reply.usage, input: 120000, totalTokens: 120001 } });
		}
		const file = manager.getSessionFile();
		await openSession(file);
		await dispatch({ action: "settings", changes: { "compaction.enabled": true, "compaction.keep_recent_tokens": 1, "compaction.model": "gui-fixture/third" } });
		const summary = Promise.withResolvers<ModelResponse>();
		replies.title = () => summary.promise;
		const task = send("继续处理");
		try {
			await expect.poll(() => snapshot().compacting).toEqual({ kind: "compaction", retry: null });
			const entryId = manager.getLeafId();
			if (!entryId) throw new Error("缺少分支起点");
			await expect(dispatch({ action: "navigate", entryId, summarize: false })).rejects.toThrow("请先停止或等待当前操作结束");
		} finally { summary.resolve({ text: "已完成文件检查" }); await task; }
		await expect.poll(() => snapshot().compacting).toBe(false);
		expect(requests.find(request => !request.tools)).toMatchObject({ model: "third", reasoning_effort: "low" });
		expect(requests.at(-1)?.model).toBe("test");
		expect(snapshot().entries).toContainEqual(expect.objectContaining({ type: "compaction" }));
		expect(JSON.stringify(snapshot().messages)).toContain("已完成文件检查");
	});
});
