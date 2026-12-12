import { readFile, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parseSessionEntries } from "../../../../src/harness/session/history/jsonl.ts";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { GuiHistory } from "../../../../src/gui/shared/projection/history.ts";
import { GuiPayloads } from "../../../../src/gui/shared/projection/payloads.ts";
import { sessionTree } from "../../../../src/gui/frontend/features/sessions/tree.ts";
import { contextMessages, hasContextMessages, locateTranscript } from "../../../../src/gui/frontend/features/chat/transcript/transcript-location.ts";
import { assistant } from "../../helpers/transcript-fixtures.ts";
import { useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-history-projection-");

const user = (content: string) => ({ role: "user" as const, content, timestamp: 100 });

describe("统一历史身份", () => {
	it("空会话元数据不算正文，首条消息到达后不再为空", () => {
		const manager = SessionManager.inMemory();
		manager.appendModelChange("test", "test");
		const history = new GuiHistory(new GuiPayloads());
		expect(hasContextMessages(history.project(manager))).toBe(false);
		manager.appendMessage(user("你好"));
		expect(hasContextMessages(history.project(manager))).toBe(true);
		manager.branch(null);
		expect(hasContextMessages(history.project(manager))).toBe(false);
		expect(contextMessages(history.project(manager))).toEqual([]);
	});
	it.each([undefined, "昨天", 1e20])("导入用户消息的时间 %j 不可展示时保留正文", (timestamp) => {
		const entries = parseSessionEntries([
			{ type: "session", version: 3, id: "fixture", cwd: temp.path, timestamp: "2026-09-28T00:00:00Z" },
			{ type: "message", id: "question", parentId: null, timestamp: "2026-09-28T00:00:00Z", message: { role: "user", content: "历史问题", timestamp } },
		].map((entry) => JSON.stringify(entry)).join("\n"));
		const manager = SessionManager.inMemory(temp.path, entries);
		expect(contextMessages(new GuiHistory(new GuiPayloads()).project(manager))).toEqual([{ role: "user", content: "历史问题", timestamp: null }]);
	});
	it("切回已有分支时按该分支显示历史", () => {
		const manager = SessionManager.inMemory();
		const first = manager.appendMessage(user("第一条")).id;
		manager.appendMessage(user("第二条"));
		const history = new GuiHistory(new GuiPayloads());
		const before = history.project(manager);
		manager.branch(first);
		const branch = history.project(manager);
		expect(branch.entries).toBe(before.entries);
		expect(branch.contextEntryIds).toEqual([first]);
	});
	it("重读同一文件后即使条目数和叶节点相同，也不复用旧正文", async () => {
		const manager = SessionManager.create(temp.path, temp.path);
		manager.appendMessage(user("旧正文"));
		const file = manager.getSessionFile();
		if (!file) throw new Error("缺少会话文件");
		const history = new GuiHistory(new GuiPayloads());
		const before = history.project(manager);
		await writeFile(file, (await readFile(file, "utf8")).replace("旧正文", "新正文"));
		const after = history.project(SessionManager.open(file));
		expect(after.contextEntryIds).toEqual(before.contextEntryIds);
		expect(after.entries.flatMap((entry) => entry.messages)).toEqual([user("新正文")]);
		expect(before.entries.flatMap((entry) => entry.messages)).toEqual([user("旧正文")]);
	});
	it("压缩重排与相同时间戳不影响定位，正文只传一份", () => {
		const manager = SessionManager.inMemory();
		const old = manager.appendMessage(user("已压缩的问题")).id;
		const kept = manager.appendMessage(user("保留的问题")).id;
		const answer = manager.appendMessage(assistant([{ type: "text", text: "唯一完整回复" }], "stop")).id;
		const summary = manager.appendCompaction({ summary: "上下文摘要", firstKeptEntryId: kept, tokensBefore: 1000 }).id;
		const history = new GuiHistory(new GuiPayloads()).project(manager);
		const snapshot = { ...history, leafId: manager.getLeafId() };
		const current = locateTranscript(snapshot, kept);
		expect(current.entryIds).toEqual([summary, kept, answer]);
		expect(current.preview).toBe(false);
		expect(contextMessages(snapshot)).toEqual(current.messages);
		expect(current.contextCount).toBe(3);
		expect(locateTranscript(snapshot, old)).toMatchObject({ preview: true, entryIds: [old], messages: [user("已压缩的问题")], contextCount: 3 });
		expect(JSON.stringify(history).split("唯一完整回复")).toHaveLength(2);
		expect(sessionTree(history.entries, snapshot.leafId)[0]?.entry.id).toBe(old);
	});
	it("带系统状态的压缩条目为每条消息保留相同的来源 ID，消息树只展示摘要", () => {
		const timestamp = "2026-09-28T00:00:00.000Z";
		const manager = SessionManager.inMemory("/workspace", [
			{ type: "session", version: 3, id: "fixture", cwd: "/workspace", timestamp },
			{ type: "compaction", id: "summary", parentId: null, timestamp, summary: "历史摘要", firstKeptEntryId: "", tokensBefore: 100,
				systemMessage: { role: "system", content: "系统提示", timestamp: 100 } },
		]);
		const history = new GuiHistory(new GuiPayloads()).project(manager);
		const current = locateTranscript({ ...history, leafId: "summary" }, "summary");
		expect(current.entryIds).toEqual(["summary", "summary"]);
		expect(current.contextCount).toBe(2);
		expect(contextMessages(history)).toEqual(current.messages);
		expect(current.messages.map((message) => message.role)).toEqual(["system", "compactionSummary"]);
		expect(current.preview).toBe(false);
		expect(sessionTree(history.entries, "summary")).toHaveLength(1);
	});
	it("追加消息和标签不会重新转换未变化的正文", () => {
		const manager = SessionManager.inMemory();
		const first = manager.appendMessage(user("最初的问题")).id;
		const history = new GuiHistory(new GuiPayloads());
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
		const payloads = new GuiPayloads();
		const image = { type: "image" as const, data: "aW1hZ2U=", mimeType: "image/png" };
		const message = payloads.message({ role: "user", content: [image], timestamp: 1 });
		if (message.role !== "user" || typeof message.content === "string") throw new Error("缺少用户正文");
		const block = message.content[0];
		if (block?.type !== "image") throw new Error("缺少图片引用");
		expect(payloads.image(block.imageId)).toBe(image.data);
		const details = { data: "原始业务字段", mimeType: "image/png", nested: image };
		const output = payloads.output("extension", { content: [{ type: "text", text: "扩展结果" }], details });
		expect(output).toMatchObject({ preview: { details } });
		const call = assistant([{ type: "toolCall", id: "call", name: "extension", arguments: details }]);
		expect(payloads.message(call)).toEqual(call);
	});
	it("大工具结果通过显式引用读取，展开后仍能加载其中的图片", () => {
		const payloads = new GuiPayloads();
		const text = "完整结果".repeat(20_000);
		const output = payloads.output("extension", { content: [{ type: "text", text }, { type: "image", data: "aW1hZ2U=", mimeType: "image/png" }] });
		if (!output.fullId) throw new Error("缺少工具结果引用");
		expect(JSON.stringify(output).length).toBeLessThan(1000);
		const full = payloads.toolOutput(output.fullId);
		expect(full.content).toEqual([{ type: "text", text }, { type: "image", mimeType: "image/png", imageId: expect.any(String) }]);
		const image: unknown = Array.isArray(full.content) ? full.content[1] : undefined;
		if (!image || typeof image !== "object" || !("imageId" in image) || typeof image.imageId !== "string") throw new Error("缺少图片引用");
		expect(payloads.image(image.imageId)).toBe("aW1hZ2U=");
	});
});
