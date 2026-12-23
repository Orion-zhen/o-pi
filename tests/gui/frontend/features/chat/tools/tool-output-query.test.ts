import { act, createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AttachmentStore } from "../../../../../../src/host/history/attachment-store.ts";
import { SessionTranscript } from "../../../../../../src/host/updates/transcript.ts";
import type { ToolOutputView, ToolResultView } from "../../../../../../src/protocol/messages.ts";
import type { Query } from "../../../../../../src/protocol/queries.ts";
import type { PayloadQuery } from "../../../../../../src/gui/frontend/connection/query-context.ts";
import { ToolActivity } from "../../../../../../src/gui/frontend/features/chat/tools/tool-activity.tsx";
import { clickButton, useChatFixture } from "../../../../helpers/render.ts";
import { assistant, shell } from "../../../../../helpers/transcript-fixtures.ts";
import { createTestSession } from "../../../../../helpers/session-manager.ts";

const query = vi.fn<Query<PayloadQuery>>();
const renderRoot = useChatFixture(query as Query<PayloadQuery>);
let payloads: AttachmentStore;
const large = (text: string) => ({ content: [{ type: "text" as const, text: text.repeat(70_000) }] });
const progress = (text: string) => payloads.progress(shell.id, shell.name, large(text));
const output = () => document.querySelector('pre[aria-label="输出"]')?.textContent;
function render(value: ToolOutputView, state: "running" | "completed" = "running") {
	const tool = { id: shell.id, name: shell.name, args: shell.arguments, state, output: value };
	return renderRoot(createElement(ToolActivity, { tool }));
}

beforeEach(() => {
	payloads = new AttachmentStore();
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
		await render(payloads.complete(shell.id, shell.name, final, false), "completed");
		expect(output()).toContain("构建完成");
	});

	it("新进度读取期间保留正文，失败后改为提示，下一版可恢复", async () => {
		await render(progress("a"));
		await clickButton(".activity-summary");
		const pending = Promise.withResolvers<ToolResultView>();
		query.mockReturnValueOnce(pending.promise);
		await render(progress("b"));
		expect(output()).toBe("a".repeat(70_000));
		await act(async () => pending.reject(new Error("进度读取失败")));
		expect(document.querySelector('[role="alert"]')?.textContent).toContain("进度读取失败");
		expect(output()).toBeUndefined();
		await render(progress("c"));
		expect(document.querySelector('[role="alert"]')).toBeNull();
		expect(output()).toBe("c".repeat(70_000));
	});

	it("静态结果首次读取失败可重开重试，成功后再折叠重开不重复查询", async () => {
		await render(payloads.output(shell.name, large("x")), "completed");
		query.mockRejectedValueOnce(new Error("连接中断"));
		await clickButton(".activity-summary");
		expect(document.querySelector('[role="alert"]')?.textContent).toContain("连接中断");
		await clickButton(".activity-summary");
		await clickButton(".activity-summary");
		expect(output()).toBe("x".repeat(70_000));
		await clickButton(".activity-summary");
		await clickButton(".activity-summary");
		expect(query).toHaveBeenCalledTimes(2);
		expect(output()).toBe("x".repeat(70_000));
	});

	it("子会话从实时切到历史时读取新引用，等待时不展示旧正文", async () => {
		await render(payloads.child().output(shell.name, large("x")), "completed");
		await clickButton(".activity-summary");
		expect(output()).toBe("x".repeat(70_000));
		const pending = Promise.withResolvers<ToolResultView>();
		query.mockReturnValueOnce(pending.promise);
		const next = payloads.child().output(shell.name, large("y"));
		if (!next.fullId) throw new Error("缺少历史结果引用");
		const value = payloads.toolOutput(next.fullId);
		await render(next, "completed");
		expect(output()).toBeUndefined();
		expect(document.querySelector('[role="status"]')?.textContent).toContain("正在读取工具结果");
		await act(async () => pending.resolve(value));
		expect(output()).toBe("y".repeat(70_000));
	});

	it("完成结果进入历史时，已展开的卡片不重新读取或清空正文", async () => {
		const { content } = large("x");
		const manager = createTestSession();
		const transcript = new SessionTranscript(manager, payloads, { isConfiguredFree: () => false });
		manager.appendMessage(assistant([shell]));
		const tool = { toolCallId: shell.id, toolName: shell.name, isError: false };
		transcript.accept({ type: "tool_execution_start", toolCallId: shell.id, toolName: shell.name, args: shell.arguments });
		transcript.accept({ type: "tool_execution_end", ...tool, result: { content } });
		const live = transcript.snapshot().liveTools[0]?.output;
		if (!live) throw new Error("缺少实时结果");
		await render(live, "completed");
		await clickButton(".activity-summary");
		const result = { role: "toolResult" as const, ...tool, content, timestamp: 1 };
		transcript.accept({ type: "message_start", message: result });
		transcript.accept({ type: "message_end", message: result });
		manager.appendMessage(result);
		const message = transcript.snapshot().entries.at(-1)?.messages[0];
		if (message?.role !== "toolResult") throw new Error("缺少历史结果");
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
