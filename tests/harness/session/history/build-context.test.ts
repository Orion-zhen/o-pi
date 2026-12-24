import { expect, it } from "vitest";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { createTestSession } from "../../../helpers/session-manager.ts";
import { assistant, model, user } from "../../context/prune/fixtures.ts";

it("重开会话后分支摘要和压缩摘要各自生效，沿用所在分支的模型与思考等级", () => {
	const session = createTestSession();
	session.appendThinkingLevelChange("high");
	session.appendMessage(user("检查项目"));
	const reply = assistant([{ type: "text", text: "已检查" }]);
	const start = session.appendMessage(reply);
	const kept = session.appendMessage(user("修复问题"));
	const result = session.appendMessage(assistant([{ type: "text", text: "已修复" }]));
	const summary = session.appendCompaction({ summary: "项目现状", firstKeptEntryId: kept.id, tokensBefore: 1000 });
	const tail = session.appendMessage(user("验证修复"));

	session.branchWithSummary(start.id, { summary: "已尝试修复" });
	session.appendModelChange("fixture", "alternative");
	session.appendThinkingLevelChange("low");
	session.appendMessage(user("换个方向"));

	const reopened = SessionManager.open(session.getSessionFile());
	expect(reopened.buildSessionProjection()).toMatchObject({
		model: { provider: "fixture", modelId: "alternative" }, thinkingLevel: "low",
		messages: [user("检查项目"), reply, { role: "branchSummary", summary: "已尝试修复" }, user("换个方向")],
	});
	reopened.branch(tail.id);
	expect(reopened.buildSessionProjection()).toMatchObject({
		model: { provider: model.provider, modelId: model.id }, thinkingLevel: "high",
		messages: [{ role: "compactionSummary", summary: "项目现状" }, kept.message, result.message, tail.message],
	});
	expect(reopened.buildContextEntries().map(entry => entry.id)).toEqual([summary.id, kept.id, result.id, tail.id]);
});

it("续写 Pi 的零保留压缩会话时，只把最新摘要和新对话交给模型", () => {
	const source = createTestSession();
	const { timestamp } = source.getHeader();
	const session = SessionManager.fromEntries(source.getCwd(), { header: source.getHeader(), entries: [
		{ type: "message", id: "question", parentId: null, timestamp, message: user("早期问题") },
		{ type: "compaction", id: "first", parentId: "question", timestamp, summary: "早期摘要", firstKeptEntryId: "first", tokensBefore: 1000 },
		{ type: "message", id: "followup", parentId: "first", timestamp, message: user("后续问题") },
		{ type: "compaction", id: "second", parentId: "followup", timestamp, summary: "最新摘要", firstKeptEntryId: "second", tokensBefore: 2000 },
	] }, source.getSessionDir());
	const resumed = SessionManager.open(session.getSessionFile());
	resumed.appendMessage(user("继续"));
	expect(resumed.buildSessionProjection().messages).toMatchObject([
		{ role: "compactionSummary", summary: "最新摘要" }, user("继续"),
	]);
});
