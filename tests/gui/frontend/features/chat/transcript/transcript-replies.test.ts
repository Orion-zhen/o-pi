import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { clickButton, useChatFixture } from "../../../../helpers/render.ts";
import { modelFixture } from "../../../../../helpers/snapshot-fixture.ts";
import { Transcript } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript.tsx";
import { assistant, call, manualSkill, result, source, text, thinking, user } from "../../../../../helpers/transcript-fixtures.ts";

const mount = useChatFixture();

describe("回复末尾活动标记", () => {
	it("思考、工具调用和正文输出时底栏都显示当前请求的模型", async () => {
		const request = { ...assistant([thinking, call]), responseModel: "actual" };
		const models = [modelFixture({ name: "Original" })];
		const show = async (value: Parameters<typeof source>[0]) => {
			await mount(createElement(Transcript, { source: source({ streaming: true, models, messages: [user], ...value }) }));
			return document.querySelector('.reply-breathing:not([aria-hidden="true"])');
		};
		expect((await show({}))?.textContent).toBe("正在处理");
		const pending = { ...request, stopReason: "pending" as const };
		const indicator = await show({ streamingMessage: { ...pending, content: [thinking] } });
		expect(indicator?.querySelector("strong")?.textContent).toBe("Original → actual");
		expect(indicator?.getAttribute("aria-label")).toBe("Original → actual 正在思考");
		expect((await show({ streamingMessage: pending }))?.getAttribute("aria-label")).toBe("Original → actual 正在调用工具");
		const messages = [user, request, result];
		expect((await show({ messages }))?.getAttribute("aria-label")).toBe("Original → actual 正在处理");
		const next = { ...assistant([thinking], "pending"), model: "next" };
		expect((await show({ messages, streamingMessage: next }))?.getAttribute("aria-label")).toBe("next 正在思考");
		const writing = await show({ messages, streamingMessage: { ...next, content: [thinking, text("回答中")] } });
		expect(writing?.getAttribute("aria-label")).toBe("next 正在处理");
		expect(writing?.querySelector(":not([inert]) > strong")?.textContent).toBe("next");
		expect(document.querySelector(".reply-answer .message-identity strong")?.textContent).toBe("next");
	});

	it("重试时失败片段留在过程里，成功后只展示恢复的正文", async () => {
		const failed = { ...assistant([text("中断的片段")], "error"), errorMessage: "Connection closed." };
		const messages = [user, failed];
		await mount(createElement(Transcript, { source: source({ messages, streaming: true, retrying: true }) }));
		expect(document.querySelector(".reply-process-trigger")?.textContent).toContain("正在重试");
		expect(document.querySelector(".reply-answer")).toBeNull();
		await mount(createElement(Transcript, { source: source({ messages: [...messages, assistant([text("重试完成")], "stop")] }) }));
		expect(document.querySelector(".reply-answer article")?.textContent).toBe("重试完成");
		await clickButton(".reply-process-trigger");
		expect(document.querySelector(".message.error")?.textContent).toBe("Connection closed.");
	});

	it("分支总结重试时保留尝试次数，区分等待和请求中", async () => {
		const status = async (retryAt: number | null) => {
			const snapshot = source({ messages: [user, assistant([text("完成")], "stop")],
				compacting: { kind: "branchSummary", retry: { attempt: 2, maxAttempts: 3, retryAt } } });
			await mount(createElement(Transcript, { source: snapshot }));
			return document.querySelector(".reply-breathing")?.textContent;
		};
		expect(await status(Date.now() + 8000)).toMatch(/分支总结失败，\d+ 秒后重试 2\/3/);
		expect(await status(null)).toBe("正在重新总结分支 2/3");
	});

	it.each(["stop", "aborted", "error"] as const)("结束状态 %s 不保留活动标记", async (reason) => {
		const snapshot = source({ messages: [user, assistant([text("回复")], reason)] });
		await mount(createElement(Transcript, { source: snapshot }));
		expect(document.querySelector(".reply-breathing")).toBeNull();
	});
});

describe("整轮处理过程折叠", () => {
	it("裁剪后立即标记过程和思考工具折叠栏，切换到未裁剪分支后移除标记", async () => {
		const second = { ...call, id: "read-2" };
		const secondResult = { ...result, toolCallId: second.id };
		const snapshot = source({ messages: [user,
			assistant([text("先检查"), thinking, call, second]), result, secondResult,
			assistant([text("检查完成")], "stop"),
		] });
		const messages = snapshot.messages.map(m => m.role === "toolResult" ? { ...m, pruned: true } : m);
		await mount(createElement(Transcript, { source: { ...snapshot, messages } }));
		expect(document.querySelector(".reply-process-trigger")?.textContent).toContain("已裁剪");
		expect(document.querySelector(".reply-activity .pruned-text-active")?.textContent).toContain("2 次工具调用");
		await mount(createElement(Transcript, { source: snapshot }));
		expect(document.querySelector(".reply-process-trigger")?.textContent).not.toContain("已裁剪");
		expect(document.querySelector(".pruned-text-active")).toBeNull();
	});

	it("完成后收起过程正文与活动，最终报告保持展开", async () => {
		const second = { ...call, id: "read-2" };
		const third = { ...call, id: "read-3" };
		const snapshot = source({ messages: [user,
			assistant([text("先检查组件"), thinking, call]), result,
			assistant([thinking, text(" \n\t"), second]), { ...result, toolCallId: second.id },
			assistant([text("\n"), thinking, text("接下来检查样式"), third]), { ...result, toolCallId: third.id },
			assistant([thinking, text("检查完成"), text("没有发现问题"), text("\n\t")], "stop"),
		] });
		await mount(createElement(Transcript, { source: snapshot }));
		expect(document.querySelector(".reply-process-trigger")?.getAttribute("aria-expanded")).toBe("false");
		expect([...document.querySelectorAll(".reply-answer article")].map(article => article.textContent))
			.toEqual(["检查完成", "没有发现问题"]);
		await clickButton(".reply-process-trigger");
		expect(document.querySelector(".reply-process-trigger")?.getAttribute("aria-expanded")).toBe("true");
		expect([...document.querySelectorAll(".assistant-reply article")].map(article => article.textContent))
			.toEqual(["先检查组件", "接下来检查样式", "检查完成", "没有发现问题"]);
		expect([...document.querySelectorAll(".reply-process-trigger .reply-counts > span")].map(item => item.textContent))
			.toEqual(["思考 4", "工具调用 3"]);
		expect([...document.querySelectorAll(".reply-activity .reply-counts")].map(counts => [...counts.children].map(item => item.textContent)))
			.toEqual([["3 段思考", "2 次工具调用"], ["1 段思考", "1 次工具调用"]]);
		expect(document.querySelector('.reply-activity > [aria-expanded="true"]')).toBeNull();
	});

	it("流式正文出现时仅折叠前面的思考和工具，后续工具不隐藏中途正文", async () => {
		const progress = [thinking, text("我先检查")];
		const request = assistant([...progress, call]);
		const messages = [user, request, result];
		const stream = (content: typeof request.content, history: typeof messages = [user]) => {
			const snapshot = source({ messages: history, streamingMessage: assistant(content, "pending"), streaming: true });
			return mount(createElement(Transcript, { source: snapshot }));
		};
		const activities = () => [...document.querySelectorAll(".reply-activity > button")].map(button => button.getAttribute("aria-expanded"));
		await stream([thinking]);
		expect(activities()).toEqual(["true"]);
		expect(document.querySelector(".activity-thinking .thinking-content")?.textContent).toBe(thinking.thinking);
		await stream(progress);
		expect(activities()).toEqual(["false"]);
		expect(document.querySelector(".reply-answer article")?.textContent).toBe("我先检查");
		await stream(request.content);
		expect(activities()).toEqual(["false", "true"]);
		expect(document.querySelector(".assistant-reply article")?.textContent).toBe("我先检查");
		expect(document.querySelector(".reply-answer")).toBeNull();
		const report = "检查完成。\n\n**结论**：没有发现问题。";
		await stream([text("检查完成。")], messages);
		await stream([text(report)], messages);
		expect(document.querySelector(".reply-answer article strong")?.textContent).toBe("结论");
		await mount(createElement(Transcript, { source: source({ messages: [...messages, assistant([text(report)], "stop")] }) }));
		expect(document.querySelector(".reply-answer article")?.textContent).toBe("检查完成。\n结论：没有发现问题。");
	});

	it("上一轮完成后手动加载，再开始下一轮，技能卡片保持在两轮之间", async () => {
		const snapshot = source({ messages: [user, assistant([text("上一轮完成")], "stop"), manualSkill,
			{ ...user, content: "下一轮任务", timestamp: 300 }], streamingMessage: assistant([text("下一轮回复")], "pending"), streaming: true });
		await mount(createElement(Transcript, { source: snapshot }));
		expect([...document.querySelectorAll(".reply-answer article, .transcript-row > .skill-message .activity-target")].map(node => node.textContent))
			.toEqual(["上一轮完成", manualSkill.details.name, "下一轮回复"]);
	});
});
