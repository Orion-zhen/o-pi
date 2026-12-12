import { expect, it } from "vitest";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";

const user = (content: string) => ({ role: "user" as const, content, timestamp: 1 });

it("标签覆盖和清除只改变标记，不进入模型上下文", () => {
	const session = SessionManager.inMemory();
	const { id } = session.appendMessage(user("hello"));
	expect(session.getLabel(id)).toBeUndefined();
	session.appendLabelChange(id, "first");
	session.appendLabelChange(id, "second");
	expect(session.getLabel(id)).toBe("second");
	session.appendLabelChange(id, undefined);
	expect(session.getLabel(id)).toBeUndefined();
	expect(session.buildSessionProjection().messages).toEqual([user("hello")]);
});

it("复制分支只保留路径上条目的最终标签和对应时间", () => {
	const session = SessionManager.inMemory();
	const first = session.appendMessage(user("first"));
	const second = session.appendMessage(user("second"));
	const third = session.appendMessage(user("third"));
	session.appendLabelChange(first.id, "old");
	const start = session.appendLabelChange(first.id, "start");
	const end = session.appendLabelChange(second.id, "end");
	session.appendLabelChange(third.id, "other");

	session.createBranchedSession(second.id);
	expect(session.getLabel(first.id)).toBe("start");
	expect(session.getLabel(second.id)).toBe("end");
	expect(session.getLabel(third.id)).toBeUndefined();
	expect(session.getBranch().filter(entry => entry.type === "label")).toMatchObject([
		{ targetId: first.id, label: "start", timestamp: start.timestamp },
		{ targetId: second.id, label: "end", timestamp: end.timestamp },
	]);
});

it("复制时移除中间标签并重连子节点与压缩保留区", () => {
	const session = SessionManager.inMemory();
	const first = session.appendMessage(user("hello"));
	const label = session.appendLabelChange(first.id, "checkpoint");
	const model = session.appendModelChange("anthropic", "claude-test");
	session.appendMessage(user("followup"));
	const summary = session.appendCompaction({ summary: "summary", firstKeptEntryId: label.id, tokensBefore: 200 });

	session.createBranchedSession(summary.id);
	expect(session.getEntry(model.id)?.parentId).toBe(first.id);
	expect(session.getEntry(summary.id)).toMatchObject({ firstKeptEntryId: model.id });
	expect(session.buildSessionProjection().messages).toMatchObject([
		{ role: "compactionSummary", summary: "summary" }, user("followup"),
	]);
});

it("拒绝给不存在的节点添加标签", () => {
	const session = SessionManager.inMemory();
	expect(() => session.appendLabelChange("non-existent", "label")).toThrow("Entry non-existent not found");
});
