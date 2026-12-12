import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { assistant } from "../../helpers/transcript-fixtures.ts";
import { describe, expect, it } from "vitest";
import type { GuiClient } from "../../../../src/gui/host/client.ts";
import type { ModelResponse } from "../../../helpers/model-server.ts";
import { deferred } from "../../../helpers/async.ts";
import { prompt } from "../../helpers/session-fixture.ts";
import { readSnapshot } from "../read-snapshot.ts";
import { dispatchCurrent } from "../current-session.ts";

export function compactionTests(context: () => {
	host: GuiClient;
	cwd: string;
	setSummaryReply: (reply: () => Promise<ModelResponse>) => void;
}) {
	describe("GUI 自动压缩", () => {
		it("恢复接近上下文上限的历史后继续对话会自动压缩，摘要进入历史", async () => {
			const { host, cwd, setSummaryReply } = context();
			const manager = SessionManager.create(cwd);
			for (const text of ["第一轮", "第二轮"]) {
				manager.appendMessage({ role: "user", content: text, timestamp: Date.now() });
				const reply = assistant([{ type: "text", text: "已处理" }], "stop");
				manager.appendMessage({ ...reply, provider: "gui-fixture", timestamp: Date.now(), usage: { ...reply.usage, input: 120000, totalTokens: 120001 } });
			}
			const file = manager.getSessionFile();
			if (!file) throw new Error("缺少会话文件");
			await host.dispatch({ action: "openSession", path: file }, null);
			await dispatchCurrent(host, { action: "settings", ...readSnapshot(host).settings, compaction: true, keepRecentTokens: 1 });
			const summary = deferred<ModelResponse>();
			setSummaryReply(() => summary.promise);
			const task = dispatchCurrent(host, prompt("继续处理"));
			try {
				await expect.poll(() => readSnapshot(host).compacting).toEqual({ kind: "compaction", retry: null });
			} finally { summary.resolve({ text: "已完成文件检查" }); await task; }
			await expect.poll(() => readSnapshot(host).compacting).toBe(false);
			expect(readSnapshot(host).entries).toContainEqual(expect.objectContaining({ type: "compaction" }));
			expect(JSON.stringify(readSnapshot(host).messages)).toContain("已完成文件检查");
		});
	});
}
