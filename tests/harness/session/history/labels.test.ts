import { expect, it } from "vitest";
import { createTestSession } from "../../../helpers/session-manager.ts";

const user = (content: string) => ({ role: "user" as const, content, timestamp: 1 });

it("标签覆盖和清除只改变标记，不进入模型上下文", () => {
	const session = createTestSession();
	const { id } = session.appendMessage(user("hello"));
	expect(session.getLabel(id)).toBeUndefined();
	session.appendLabelChange(id, "first");
	session.appendLabelChange(id, "second");
	expect(session.getLabel(id)).toBe("second");
	session.appendLabelChange(id, "");
	expect(session.getLabel(id)).toBeUndefined();
	expect(session.buildSessionProjection().messages).toEqual([user("hello")]);
});

it("复制分支只保留路径上条目的最终标签和对应时间", () => {
	const session = createTestSession();
	const first = session.appendMessage(user("first"));
	const second = session.appendMessage(user("second"));
	const third = session.appendMessage(user("third"));
	session.appendLabelChange(first.id, "old");
	const start = session.appendLabelChange(first.id, "start");
	const end = session.appendLabelChange(second.id, "end");
	session.appendLabelChange(third.id, "other");

	const fork = session.fork(second.id);
	expect(session.getLabel(third.id)).toBe("other");
	expect(fork.getLabel(first.id)).toBe("start");
	expect(fork.getLabel(second.id)).toBe("end");
	expect(fork.getLabel(third.id)).toBeUndefined();
	expect(fork.getBranch().filter(entry => entry.type === "label")).toMatchObject([
		{ targetId: first.id, label: "start", timestamp: start.timestamp },
		{ targetId: second.id, label: "end", timestamp: end.timestamp },
	]);
});

it("复制时移除中间标签并重连子节点与压缩保留区", () => {
	const session = createTestSession();
	const first = session.appendMessage(user("hello"));
	const label = session.appendLabelChange(first.id, "checkpoint");
	const model = session.appendModelChange("anthropic", "claude-test");
	session.appendMessage(user("followup"));
	const summary = session.appendCompaction({ summary: "summary", firstKeptEntryId: label.id, tokensBefore: 200 });

	const fork = session.fork(summary.id);
	expect(fork.getEntry(model.id)?.parentId).toBe(first.id);
	expect(fork.getEntry(summary.id)).toMatchObject({ firstKeptEntryId: model.id });
	expect(fork.buildSessionProjection().messages).toMatchObject([
		{ role: "compactionSummary", summary: "summary" }, user("followup"),
	]);
});
