import { expect, it } from "vitest";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { appendPiReplacement, createTestSession } from "../../../helpers/session-manager.ts";
import { assistant, user } from "../../context/prune/fixtures.ts";

it("Pi 编辑后的回复保留原始正文和用量，重试隐藏失败尝试只影响当前分支", () => {
	const session = createTestSession();
	const question = session.appendMessage(user("检查项目"));
	const failed = session.appendMessage({ ...assistant([{ type: "text", text: "原始回复" }]), stopReason: "error" });
	appendPiReplacement(session, failed.id, "替换回复");

	const resumed = SessionManager.open(session.getSessionFile());
	const edited = resumed.getLeafId();
	expect(resumed.buildSessionProjection().messages).toEqual([
		question.message, { ...failed.message, content: [{ type: "text", text: "替换回复" }] },
	]);
	resumed.appendContextEdits([{ targetId: failed.id, replacement: null }]);
	const reply = resumed.appendMessage(assistant([{ type: "text", text: "重试成功" }]));

	const reopened = SessionManager.open(session.getSessionFile());
	expect(reopened.getEntry(failed.id)).toEqual(failed);
	expect(reopened.buildSessionProjection().messages).toEqual([question.message, reply.message]);
	reopened.branch(edited);
	expect(reopened.buildSessionProjection().messages.at(-1)).toMatchObject({ content: [{ text: "替换回复" }] });
});
