import { writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { TranscriptHistory } from "../../../src/host/history/projection.ts";
import { SessionTranscript } from "../../../src/host/updates/transcript.ts";
import { AttachmentStore } from "../../../src/host/history/attachment-store.ts";
import { sessionTree } from "../../../src/client/chat/session-tree.ts";
import { contextMessages, locateTranscript } from "../../../src/client/chat/locate.ts";
import { assistant } from "../../helpers/transcript-fixtures.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("opi-history-projection-");

const user = (content: string) => ({ role: "user" as const, content, timestamp: 100 });

describe("统一历史身份", () => {
	it("导入的历史问题未记录时间时保留正文", async () => {
		const file = join(temp.path, "history.jsonl");
		await writeFile(file, [
			{ type: "session", version: 3, id: "fixture", cwd: temp.path, timestamp: "2026-09-28T00:00:00Z" },
			{ type: "message", id: "question", parentId: null, timestamp: "2026-09-28T00:00:00Z", message: { role: "user", content: "历史问题" } },
		].map((entry) => JSON.stringify(entry)).join("\n"));
		const manager = SessionManager.open(file);
		expect(contextMessages(new TranscriptHistory(new AttachmentStore()).project(manager))).toEqual([{ role: "user", content: "历史问题", timestamp: null }]);
	});
	it("切换分支保留累计用量，新增后台请求时更新免费模型费用", () => {
		const manager = SessionManager.create(temp.path, temp.path);
		const transcript = new SessionTranscript(manager, new AttachmentStore(), { isConfiguredFree: () => true });
		expect(transcript.snapshot().stats.costUsd).toBeUndefined();
		const first = manager.appendMessage(user("第一条")).id;
		const answer = assistant([{ type: "text", text: "回复" }], "stop");
		manager.appendMessage(answer);
		expect(transcript.snapshot().stats.totalObservedTokens).toBe(2);
		manager.branch(first);
		expect(transcript.snapshot().stats).toMatchObject({ totalObservedTokens: 2, costUsd: 0 });
		manager.appendUsage("auto_title", answer.provider, answer.model, answer.usage);
		expect(transcript.snapshot().stats).toMatchObject({ totalObservedTokens: 4, costUsd: 0 });
	});
	it("切回已有分支时按该分支显示历史", () => {
		const manager = SessionManager.create(temp.path, temp.path);
		const first = manager.appendMessage(user("第一条")).id;
		manager.appendMessage(user("第二条"));
		const history = new TranscriptHistory(new AttachmentStore());
		const before = history.project(manager);
		manager.branch(first);
		const branch = history.project(manager);
		expect(branch.entries).toBe(before.entries);
		expect(branch.contextEntryIds).toEqual([first]);
	});
	it("压缩后系统消息和摘要共享来源，仍可按条目定位同一时间戳的旧问题", () => {
		const manager = SessionManager.create(temp.path, temp.path);
		manager.appendMessage({ role: "system", content: "系统提示", timestamp: 100 });
		const old = manager.appendMessage(user("已压缩的问题")).id;
		manager.appendMessage(assistant([{ type: "text", text: "旧回复" }], "stop"));
		const kept = manager.appendMessage(user("保留的问题")).id;
		const answer = manager.appendMessage(assistant([{ type: "text", text: "唯一完整回复" }], "stop")).id;
		const summary = manager.appendCompaction({ summary: "上下文摘要", firstKeptEntryId: kept, tokensBefore: 1000 }).id;
		const snapshot = { ...new TranscriptHistory(new AttachmentStore()).project(manager), leafId: manager.getLeafId() };
		const current = locateTranscript(snapshot, kept);
		expect(current.entryIds).toEqual([summary, summary, kept, answer]);
		expect(current.messages.map(message => message.role)).toEqual(["system", "compactionSummary", "user", "assistant"]);
		expect(current.preview).toBe(false);
		expect(contextMessages(snapshot)).toEqual(current.messages);
		const preview = locateTranscript(snapshot, old);
		expect(preview).toMatchObject({ preview: true, contextCount: 4 });
		expect(preview.messages.at(-1)).toEqual(user("已压缩的问题"));
		expect(JSON.stringify(snapshot).split("唯一完整回复")).toHaveLength(2);
		expect(sessionTree(snapshot.entries, snapshot.leafId)[0]?.entry.id).toBe(old);
	});
	it("追加消息和标签不会重新转换未变化的正文", () => {
		const manager = SessionManager.create(temp.path, temp.path);
		const first = manager.appendMessage(user("最初的问题")).id;
		const history = new TranscriptHistory(new AttachmentStore());
		const before = history.project(manager);
		manager.appendMessage(assistant([{ type: "text", text: "回复" }], "stop"));
		const after = history.project(manager);
		expect(after.entries[0]).toBe(before.entries[0]);
		manager.appendLabelChange(first, "书签");
		const labeled = history.project(manager);
		expect(labeled.entries[0]?.label).toBe("书签");
		expect(labeled.entries[0]?.messages).toBe(before.entries[0]?.messages);
		expect(before.entries[0]?.label).toBeUndefined();
	});
});

describe("载荷引用", () => {
	it("只替换标准图片块，不改写扩展数据和工具参数中的同名字段", () => {
		const payloads = new AttachmentStore();
		const image = { type: "image" as const, data: "aW1hZ2U=", mimeType: "image/png" };
		const message = payloads.message({ role: "user", content: [image], timestamp: 1 });
		if (message.role !== "user" || typeof message.content === "string") throw new Error("缺少用户正文");
		const block = message.content[0];
		if (block?.type !== "image") throw new Error("缺少图片引用");
		expect(payloads.image(block.imageId)).toBe(image.data);
		const details = { data: "原始业务字段", mimeType: "image/png", nested: image };
		const call = assistant([{ type: "toolCall", id: "call", name: "extension", arguments: details }]);
		expect(payloads.message(call)).toEqual(call);
		const result = payloads.message({ role: "toolResult", toolCallId: "call", toolName: "extension", isError: false,
			content: [{ type: "text", text: "扩展结果" }], details, timestamp: 101 });
		expect(result).toMatchObject({ output: { preview: { details } } });
	});
	it("大工具结果通过显式引用读取，展开后仍能加载其中的图片", () => {
		const payloads = new AttachmentStore();
		const text = "完整结果".repeat(20_000);
		const result = payloads.message({ role: "toolResult", toolCallId: "call", toolName: "extension", isError: false, timestamp: 101,
			content: [{ type: "text", text }, { type: "image", data: "aW1hZ2U=", mimeType: "image/png" }] });
		if (result.role !== "toolResult" || !result.output.fullId) throw new Error("缺少工具结果引用");
		expect(JSON.stringify(result).length).toBeLessThan(1000);
		const full = payloads.toolOutput(result.output.fullId);
		expect(full.content).toEqual([{ type: "text", text }, { type: "image", mimeType: "image/png", imageId: expect.any(String) }]);
		const image: unknown = Array.isArray(full.content) ? full.content[1] : undefined;
		if (!image || typeof image !== "object" || !("imageId" in image) || typeof image.imageId !== "string") throw new Error("缺少图片引用");
		expect(payloads.image(image.imageId)).toBe("aW1hZ2U=");
	});
});
