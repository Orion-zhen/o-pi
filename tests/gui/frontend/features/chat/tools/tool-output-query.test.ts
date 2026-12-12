import { act, createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MessagePayloads } from "../../../../../../src/harness/runtime/presentation/projection/payloads.ts";
import { SessionHistory } from "../../../../../../src/harness/runtime/presentation/projection/history.ts";
import type { ToolOutputView, ToolResultView } from "../../../../../../src/harness/runtime/presentation/messages/types.ts";
import type { Query } from "../../../../../../src/harness/runtime/presentation/protocol/queries.ts";
import type { PayloadQuery } from "../../../../../../src/gui/frontend/connection/query-context.ts";
import { ToolActivity } from "../../../../../../src/gui/frontend/features/chat/tools/tool-activity.tsx";
import { clickButton, useChatFixture } from "../../../../helpers/render.ts";
import { assistant, shell } from "../../../../../helpers/transcript-fixtures.ts";
import { createTestSession } from "../../../../../helpers/session-manager.ts";

const query = vi.fn<Query<PayloadQuery>>();
const renderRoot = useChatFixture(query as Query<PayloadQuery>);
let payloads: MessagePayloads;
const large = (text: string) => ({ content: [{ type: "text" as const, text: text.repeat(70_000) }] });
const progress = (text: string) => payloads.progress(shell.id, shell.name, large(text));
const output = () => document.querySelector('pre[aria-label="输出"]')?.textContent;
function render(value: ToolOutputView, state: "running" | "completed" = "running") {
	const tool = { id: shell.id, name: shell.name, args: shell.arguments, state, output: value };
	return renderRoot(createElement(ToolActivity, { tool }));
}

beforeEach(() => {
	payloads = new MessagePayloads();
	query.mockReset().mockImplementation(async ({ id }) => payloads.toolOutput(id));
});

describe("大工具结果按需查询", () => {
	it("折叠时暂停查询，重新展开后保留已有正文直到新进度到达，最终显示内联结果", async () => {
		await render(progress("a"));
		expect(query).not.toHaveBeenCalled();
		await clickButton(".activity-summary");
		expect(output()).toBe("a".repeat(70_000));
		await clickButton(".activity-summary");
		const next = progress("b");
		await render(next);
		expect(query).toHaveBeenCalledOnce();
		const pending = Promise.withResolvers<ToolResultView>();
		query.mockReturnValueOnce(pending.promise);
		await clickButton(".activity-summary");
		expect(query).toHaveBeenLastCalledWith({ query: "toolOutput", id: next.fullId });
		expect(output()).toBe("a".repeat(70_000));
		const { fullId } = next;
		if (!fullId) throw new Error("缺少工具进度引用");
		await act(async () => pending.resolve(payloads.toolOutput(fullId)));
		expect(output()).toBe("b".repeat(70_000));
		const final = { content: [{ type: "text", text: "[exit=0 duration=3.12s output=truncated]\n构建完成" }] };
		await render(payloads.retainResult(shell.id, shell.name, final, false), "completed");
		expect(output()).toContain("构建完成");
		expect(payloads.toolOutput(fullId).content).toEqual(final.content);
	});

	it("完成结果进入历史时，已展开的卡片不重新读取或清空正文", async () => {
		const { content } = large("x");
		await render(payloads.retainResult(shell.id, shell.name, { content }, false), "completed");
		await clickButton(".activity-summary");
		const manager = createTestSession();
		manager.appendMessage(assistant([shell]));
		manager.appendMessage({ role: "toolResult", toolCallId: shell.id, toolName: shell.name, content, isError: false, timestamp: 1 });
		const message = new SessionHistory(payloads).project(manager).entries.flatMap((entry) => entry.messages).find((item) => item.role === "toolResult");
		if (!message) throw new Error("缺少历史结果");
		await render(message.output, "completed");
		expect(query).toHaveBeenCalledOnce();
		expect(output()).toBe(content[0]?.text);
	});

	it("迟到的旧请求不能覆盖已显示的新进度", async () => {
		const first = progress("a");
		if (!first.fullId) throw new Error("缺少工具进度引用");
		const old = payloads.toolOutput(first.fullId);
		const pending = Promise.withResolvers<ToolResultView>();
		query.mockReturnValueOnce(pending.promise);
		await render(first);
		await clickButton(".activity-summary");
		expect(document.querySelector('[role="status"]')?.textContent).toContain("正在读取工具结果");
		await render(progress("b"));
		await act(async () => pending.resolve(old));
		expect(output()).toBe("b".repeat(70_000));
	});
});
