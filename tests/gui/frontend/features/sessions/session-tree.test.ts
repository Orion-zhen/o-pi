import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { createTestSession } from "../../../../helpers/session-manager.ts";
import type { CustomMessageEntry, SessionEntry } from "../../../../../src/harness/session/history/types.ts";
import { SKILL_CONTEXT_MESSAGE, type SkillLoadDetails } from "../../../../../src/harness/context/skills/types.ts";
import { sessionTree } from "../../../../../src/gui/frontend/features/sessions/tree.ts";
import { GuiPayloads } from "../../../../../src/gui/shared/projection/payloads.ts";
import { GuiHistory } from "../../../../../src/gui/shared/projection/history.ts";
import { assistant, call, result } from "../../../helpers/transcript-fixtures.ts";
import { SessionTree } from "../../../../../src/gui/frontend/features/sessions/session-tree.tsx";
import { renderWithTooltip } from "../../../helpers/render.ts";

const body = "先检查任务范围。";
const header = '<invoked_skill root="skill://development"/>';
const skill: CustomMessageEntry<SkillLoadDetails> = {
	type: "custom_message", id: "skill-entry", parentId: null, timestamp: "2026-09-20T00:00:00.000Z",
	customType: SKILL_CONTEXT_MESSAGE, display: true, content: `${header}\n\n${body}`,
	details: { name: "development", root: "skill://development", scope: "user", loadedBy: "manual", contentHash: "hash", deduplicated: false, chars: body.length },
};

function render(entry: SessionEntry) {
	const manager = createTestSession();
	manager.copyEntries(manager.getHeader(), [entry]);
	const history = new GuiHistory(new GuiPayloads()).project(manager);
	return renderWithTooltip(createElement(SessionTree, {
		entries: history.entries, leafId: entry.id, send: async () => {}, locate() {},
	}));
}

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
		const tree = sessionTree(new GuiHistory(new GuiPayloads()).project(manager).entries, manager.getLeafId());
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
		const tree = sessionTree(new GuiHistory(new GuiPayloads()).project(manager).entries, manager.getLeafId());
		expect(tree.map((node) => node.entry.id)).toEqual([userId]);
		expect(tree[0]?.children.map((node) => node.entry.id)).toEqual([first, second]);
	});
});

it("多层分叉按会话顺序展示，各分支消息都有定位入口", () => {
	const manager = createTestSession();
	const ask = (content: string) => manager.appendMessage({ role: "user", content, timestamp: 0 }).id;
	const root = ask("分析项目");
	const first = manager.appendMessage(assistant([{ type: "text", text: "第一版分析" }], "stop")).id;
	ask("检查依赖");
	manager.branch(first);
	ask("检查测试");
	manager.branch(root);
	manager.appendMessage(assistant([{ type: "text", text: "第二版分析" }], "stop"));
	const { entries } = new GuiHistory(new GuiPayloads()).project(manager);
	const document = renderWithTooltip(createElement(SessionTree, { entries, leafId: manager.getLeafId(), send: async () => {}, locate() {} }));
	expect([...document.querySelectorAll('button[aria-label^="定位消息"]')].map((button) => button.textContent))
		.toEqual(["分析项目", "第一版分析", "检查依赖", "检查测试", "第二版分析"]);
});

describe("会话树技能消息", () => {
	it("隐藏 system、usage 和 context_edit 节点，不隐藏被上下文删除的原始消息", () => {
		const manager = createTestSession();
		manager.appendMessage({ role: "system", content: "private instructions", timestamp: 0 });
		const usage = assistant([]).usage;
		manager.appendUsage("cache_warm", "test", "test", usage);
		const userId = manager.appendMessage({ role: "user", content: "继续", timestamp: 1 }).id;
		const failed = manager.appendMessage(assistant([{ type: "text", text: "失败尝试" }], "error"));
		manager.omitFromContext(failed.id);
		const tree = sessionTree(new GuiHistory(new GuiPayloads()).project(manager).entries, manager.getLeafId());
		expect(tree).toMatchObject([{ entry: { id: userId }, children: [{ entry: { id: failed.id }, children: [] }] }]);
	});

	it("技能摘要只显示名称与引用方式，允许从该消息创建分支", () => {
		const doc = render(skill);
		expect(doc.querySelector(".tree-message-preview")?.textContent).toBe("development · 手动引用");
		expect(doc.querySelector('button[aria-label="创建分支"]')).not.toBeNull();
	});

	it("重复加载使用去重状态，不显示空正文或协议标签", () => {
		const doc = render({ ...skill, content: header, details: { ...skill.details, deduplicated: true, chars: 0 } });
		expect(doc.querySelector(".tree-message-preview")?.textContent).toBe("development · 已加载过，未重复注入");
	});

	it("其他扩展仍保留原始标题和摘要", () => {
		const doc = render({ ...skill, customType: "index-status", content: "索引已更新。", details: { status: "completed" } });
		expect(doc.querySelector(".tree-message-preview")?.textContent).toBe("索引已更新。");
	});
});
