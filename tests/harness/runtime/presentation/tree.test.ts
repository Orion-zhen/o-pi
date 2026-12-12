import { describe, expect, it } from "vitest";
import { createTestSession } from "../../../helpers/session-manager.ts";
import { sessionTree } from "../../../../src/harness/runtime/presentation/tree.ts";
import { MessagePayloads } from "../../../../src/harness/runtime/presentation/projection/payloads.ts";
import { SessionHistory } from "../../../../src/harness/runtime/presentation/projection/history.ts";
import { assistant, call, result } from "../../../helpers/transcript-fixtures.ts";

describe("会话树遍历", () => {
	it("长会话隐藏工具往返，保留用户消息和最终回复", () => {
		const manager = createTestSession();
		const userId = manager.appendMessage({ role: "user", content: "检查项目", timestamp: 0 }).id;
		for (let index = 0; index < 1_100; index++) {
			const id = `read-${index}`;
			manager.appendMessage(assistant([{ ...call, id }]));
			manager.appendMessage({ ...result, toolCallId: id });
		}
		const answerId = manager.appendMessage(assistant([{ type: "text", text: "检查完成" }], "stop")).id;
		const tree = sessionTree(new SessionHistory(new MessagePayloads()).project(manager).entries, manager.getLeafId());
		expect(tree.map((node) => node.entry.id)).toEqual([userId]);
		expect(tree[0]?.children.map((node) => node.entry.id)).toEqual([answerId]);
		expect(tree[0]?.children[0]?.children).toEqual([]);
	});

	it("切换回旧分支后保留两条分支，工具结果后的回复归属原用户消息", () => {
		const manager = createTestSession();
		const userId = manager.appendMessage({ role: "user", content: "检查项目", timestamp: 0 }).id;
		manager.appendMessage(assistant([call]));
		manager.appendMessage(result);
		const first = manager.appendMessage(assistant([{ type: "text", text: "原分支回复" }], "stop")).id;
		manager.branch(userId);
		const second = manager.appendMessage(assistant([{ type: "text", text: "新分支回复" }], "stop")).id;
		manager.branch(first);
		const tree = sessionTree(new SessionHistory(new MessagePayloads()).project(manager).entries, manager.getLeafId());
		expect(tree.map((node) => node.entry.id)).toEqual([userId]);
		expect(tree[0]?.children.map((node) => node.entry.id)).toEqual([first, second]);
	});

	it("隐藏 system、usage 和 context_edit 节点，不隐藏被上下文删除的原始消息", () => {
		const manager = createTestSession();
		manager.appendMessage({ role: "system", content: "private instructions", timestamp: 0 });
		const usage = assistant([]).usage;
		manager.appendUsage("cache_warm", "test", "test", usage);
		const userId = manager.appendMessage({ role: "user", content: "继续", timestamp: 1 }).id;
		const failed = manager.appendMessage(assistant([{ type: "text", text: "失败尝试" }], "error"));
		manager.omitFromContext(failed.id);
		const tree = sessionTree(new SessionHistory(new MessagePayloads()).project(manager).entries, manager.getLeafId());
		expect(tree).toMatchObject([{ entry: { id: userId }, children: [{ entry: { id: failed.id }, children: [] }] }]);
	});
});
