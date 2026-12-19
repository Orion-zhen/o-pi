import { expect, it } from "vitest";
import { contextUsage, estimateProjectedContextTokens } from "../../../src/harness/context/budget.ts";
import { createTestSession } from "../../helpers/session-manager.ts";
import { assistant, billedReply, text, user } from "../../helpers/transcript-fixtures.ts";

it("无用量和编辑后只计当前系统指令，有用量时只补计后续消息", () => {
	const session = createTestSession();
	const tokens = () => contextUsage(session.buildSessionProjection(), 1000).tokens;
	session.appendMessage({ role: "system", content: "", sections: { project: "过期的项目说明" }, timestamp: 0 });
	session.appendMessage(user);
	session.appendMessage({ role: "system", content: "", sections: { project: "新说明" }, timestamp: 2 });
	expect(tokens()).toBe(2);

	session.appendMessage(billedReply);
	session.appendMessage({ role: "system", content: "", sections: { project: "再次修改" }, timestamp: 201 });
	session.appendMessage({ role: "user", content: "继续", timestamp: 202 });
	const failed = session.appendMessage({ ...assistant([text("未完成")], "aborted"), timestamp: 203 });
	session.appendSessionInfo("检查项目");
	expect(tokens()).toBe(billedReply.usage.totalTokens + 3);
	session.appendMessage({ role: "system", content: "", sections: { project: "最终说明" }, timestamp: 204 });
	expect(tokens()).toBe(billedReply.usage.totalTokens + 4);
	session.appendContextEdits([{ targetId: failed.id, replacement: null }]);
	expect(tokens()).toBe(4);
});

it("压缩保留区的用量不能复用，预算重估而状态等待压缩后的有效回复", () => {
	const session = createTestSession();
	session.appendMessage({ role: "system", content: "项目规则", timestamp: 0 });
	session.appendMessage(user);
	session.appendMessage(assistant([text("完成")], "stop"));
	const kept = session.appendMessage({ role: "user", content: "继续", timestamp: 101 });
	session.appendMessage(billedReply);
	session.appendCompaction({ summary: "已检查", firstKeptEntryId: kept.id, tokensBefore: 300 });
	const projection = session.buildSessionProjection();
	expect(estimateProjectedContextTokens(projection)).toBe(4);
	expect(contextUsage(projection, 1000)).toEqual({ tokens: null, contextWindow: 1000, percent: null });

	session.appendMessage({ role: "user", content: "复查", timestamp: Date.now() });
	const reply = session.appendMessage({ ...billedReply, timestamp: Date.now() });
	expect(contextUsage(session.buildSessionProjection(), 1000).tokens).toBe(billedReply.usage.totalTokens);
	session.appendContextEdits([{ targetId: reply.id, replacement: null }]);
	expect(contextUsage(session.buildSessionProjection(), 1000).tokens).toBeNull();
});
