import { createElement } from "react";
import { projectToolOutput } from "../../../../../../src/gui/shared/messages/tool-output.ts";
import { clickButton, useChatFixture } from "../../../../helpers/render.ts";
import { describe, expect, it } from "vitest";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { ToolActivity } from "../../../../../../src/gui/frontend/features/chat/tools/activity.ts";
import type { TranscriptSource, TranscriptItem } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript-items.ts";
import { transcriptReplies } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript-replies.ts";
import { Transcript } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript.tsx";
import { ToolActivity as ToolActivityView } from "../../../../../../src/gui/frontend/features/chat/tools/tool-activity.tsx";
import { Message } from "../../../../../../src/gui/frontend/features/chat/messages/message.tsx";
import { StreamingText } from "../../../../../../src/gui/frontend/ui/content/markdown.tsx";

import { assistant, call, result, shell, source } from "../../../../helpers/transcript-fixtures.ts";

const render = useChatFixture();
const transcriptItems = (source: TranscriptSource): TranscriptItem[] => transcriptReplies(source, new Set())
	.flatMap((row) => row.kind === "message" ? [row] : row.items);

describe("聊天活动投影", () => {
	it.each([null, Date.UTC(2026, 9, 1)])("历史用户正文始终可读，仅展示已知时间 %j", async (timestamp) => {
		await render(createElement(Message, { entryId: "history", value: { role: "user", content: "历史问题", timestamp } }));
		expect(document.querySelector(".user-bubble")?.textContent).toBe("历史问题");
		expect(document.querySelectorAll("time")).toHaveLength(timestamp === null ? 0 : 1);
	});

	it.each([
		[{ fullOutputPath: "/tmp/build.log" }, "完整日志：/tmp/build.log"],
		[{ fullOutputError: "disk full" }, "无法保存完整日志：disk full"],
	] as const)("回放截断的构建输出时显示%s", async (log, note) => {
		await render(createElement(Message, { entryId: "history", value: {
			role: "bashExecution", command: "npm run build", output: "Build completed", exitCode: 0,
			cancelled: false, truncated: true, timestamp: 200, ...log,
		} }));
		expect(document.body.textContent).toContain(`输出已截断，${note}`);
	});

	it("命令从生成参数到执行完成，已展开的日志持续更新并显示耗时", async () => {
		const message = assistant([shell]);
		await render(createElement(Transcript, { source: source({ streamingMessage: assistant([shell], "pending"), streaming: true }) }));
		const summary = document.querySelector(".activity-summary");
		expect(summary?.textContent).toContain("生成参数");
		await clickButton(".activity-summary");
		const progress = { content: [{ type: "text", text: "[running 0.1s]\n\nRunning tests" }] };
		await render(createElement(Transcript, { source: source({ messages: [message], streaming: true,
			liveTools: [{ toolCallId: shell.id, output: { preview: projectToolOutput(shell.name, progress, false) } }] }) }));
		expect(summary?.textContent).toContain("执行中");
		expect(document.querySelector(".activity-body")?.textContent).toContain("Running tests");
		const output = { ...result, toolName: shell.name, toolCallId: shell.id, durationMs: 250,
			content: [{ type: "text" as const, text: "[exit=0 duration=0.25s output=complete]\nTests passed" }], details: { status: "exited", exit_code: 0 } };
		await render(createElement(Transcript, { source: source({ messages: [message, output], streaming: true }) }));
		expect(document.querySelectorAll(".activity-summary")).toHaveLength(1);
		expect(summary?.textContent).toContain("250 ms");
		expect(document.querySelector(".activity-body")?.textContent).toContain("Tests passed");
	});

	it("串行执行时，前一个结果已经提交，后一个命令仍等待执行", () => {
		const items = transcriptItems(source({ messages: [assistant([call, shell]), result], streaming: true }));
		expect(items).toMatchObject([{ tool: { state: "completed" } }, { tool: { state: "pending" } }]);
	});

	it("思考完成后保持节点，不展示隐藏思考或隐藏扩展消息", () => {
		const thinking = { type: "thinking", thinking: "检查组件边界" } as const;
		const active = transcriptItems(source({ streamingMessage: assistant([thinking], "pending"), streaming: true }));
		const completed = transcriptItems(source({ messages: [assistant([thinking, call])] }));
		expect(active[0]).toMatchObject({ key: completed[0]?.key, kind: "thinking", active: true });
		expect(completed[0]).toMatchObject({ active: false });
		expect(transcriptItems(source({ messages: [assistant([{ type: "thinking", thinking: "opaque", redacted: true }]), { role: "custom", customType: "internal", content: "hidden", display: false, timestamp: 1 }] }))).toEqual([]);
	});

	it("结果流式提交与历史缺少调用时仍各展示一次", () => {
		expect(transcriptItems(source({ messages: [assistant([call])], streamingMessage: result }))).toHaveLength(1);
		expect(transcriptItems(source({ messages: [result] }))).toMatchObject([{ kind: "tool", tool: { name: "read", state: "completed", output: { preview: { content: result.content, details: result.details } } } }]);
	});

	it("区分失败、取消和无结果，不把未执行的历史标为成功", () => {
		const items = (message: AssistantMessage, output?: ToolResultMessage) => transcriptItems(source({ messages: output ? [message, output] : [message] }));
		expect(items(assistant([call]), { ...result, isError: true })[0]).toMatchObject({ tool: { state: "failed" } });
		expect(items(assistant([call], "aborted"))[0]).toMatchObject({ tool: { state: "stopped" } });
		expect(items(assistant([call]))[0]).toMatchObject({ tool: { state: "unavailable" } });
	});
});

describe("工具语义呈现", () => {
	it("并行读取完成后各自折叠，失败项仍显示错误，旧记录缺少耗时不补零", async () => {
		const missing = { ...call, id: "missing", arguments: { path: "missing.ts" } };
		await render(createElement(Transcript, { source: source({ streaming: true, messages: [assistant([call, missing]), result, {
			...result, toolCallId: missing.id, isError: true, content: [{ type: "text", text: "文件不存在" }],
		}] }) }));
		const summaries = document.querySelectorAll(".activity-summary");
		expect([...summaries].map(item => item.getAttribute("aria-expanded"))).toEqual(["false", "false"]);
		expect(summaries[0]?.textContent).toContain("app.ts");
		expect(summaries[0]?.textContent).not.toContain(" ms");
		expect(summaries[1]?.textContent).toContain("missing.ts");
		expect(document.querySelector(".activity-error")?.textContent).toBe("文件不存在");
	});

	it("子代理卡片在运行时不显示当前工具，结束后显示结果摘要", async () => {
		const task = { profile: "scout", task: "检查项目" };
		const base = { agent: task.profile, task: task.task, runId: "subagent-1", warnings: [], durationMs: 10, sessionFile: "child.jsonl" };
		async function card(state: "running" | "completed", details: unknown) {
			const tool = { id: base.runId, name: "subagent", args: task, state, output: { preview: projectToolOutput("subagent", { content: [], details }, false) } };
			await render(createElement(ToolActivityView, { tool }));
		}
		await card("running", { ...base, status: "running", currentTool: "read a.ts" });
		const runningCard = document.querySelector(".subagent-task")?.textContent;
		expect(runningCard).toContain(task.task);
		expect(runningCard).not.toContain("a.ts");
		await card("completed", { ...base, status: "completed", exitCode: 0, output: "检查完成" });
		expect(document.querySelector(".subagent-current")?.textContent).toBe("检查完成");
	});

	it.each([
		["subagent aborted", "已停止", "1 次工具调用"],
		["subagent timed out", "执行失败", "1 次工具调用 · 1 次失败"],
	] as const)("子任务中断时卡片保留部分输出，回复统计区分取消和失败：%s", async (error, state, counts) => {
		const args = { profile: "scout", task: "检查项目" };
		const call = { type: "toolCall", name: "subagent", id: "delegate", arguments: args } as const;
		const details = { agent: args.profile, task: args.task, runId: "child", sessionFile: "child.jsonl", warnings: [], durationMs: 1500,
			status: "completed", exitCode: 1, error, output: "已检查入口文件" };
		const [reply] = transcriptReplies(source({ messages: [assistant([call]), { role: "toolResult", toolCallId: call.id,
			toolName: call.name, isError: true, timestamp: 101, content: [{ type: "text", text: error }], details }] }), new Set());
		if (reply?.kind !== "reply" || reply.items[0]?.kind !== "tool") throw new Error("缺少子代理调用");
		await render(createElement(ToolActivityView, { tool: reply.items[0].tool }));
		expect(document.querySelector(".subagent-task-state")?.textContent).toBe(state);
		expect(document.querySelector(".subagent-error")?.textContent).toBe(error);
		expect(document.querySelector(".subagent-current")?.textContent).toBe(details.output);
		expect(reply.process.counts).toBe(counts);
	});

	it.each(["bash", "powershell"])("%s 卡片按命令语言高亮，显示退出码并保留纯文本日志", async (name) => {
		const args = { command: "git status" };
		const content = [{ type: "text", text: "# not a heading\n  <script>alert(1)</script>\n\u001b[31merror\u001b[0m" }];
		const tool: ToolActivity = { id: "shell-1", name, args, state: "failed",
			output: { preview: projectToolOutput(name, { content, details: { exit_code: 7 } }, true) } };
		await render(createElement(ToolActivityView, { tool }));
		await clickButton(".activity-summary");
		expect(document.querySelector(".activity-summary")?.textContent).toContain("退出 7");
		expect(document.querySelector(`pre[aria-label="命令"] code.language-${name}`)?.textContent).toBe(args.command);
		expect(document.querySelector('pre[aria-label="输出"] code')?.textContent).toBe("# not a heading\n  <script>alert(1)</script>\nerror");
		expect(document.querySelector("h1, script")).toBeNull();
	});

	it("展开编辑参数时保留文件名、修改项和布尔选项", async () => {
		const args = { path: "中文.ts", edits: [{ old: "原文", new: "新文", replace_all: true }] };
		await render(createElement(ToolActivityView, { tool: { id: "edit-1", name: "edit", args, state: "running", output: undefined } }));
		await clickButton(".activity-summary");
		await clickButton(".tool-parameters .disclosure-trigger");
		expect([...document.querySelectorAll("dt")].map((field) => field.textContent)).toEqual(["path", "edits", "old", "new", "replace_all"]);
		expect([...document.querySelectorAll("dd > span")].map((value) => value.textContent)).toEqual(["中文.ts", "原文", "新文", "是"]);
	});

	it("流式代码块从空围栏到正文均可渲染，未知语言作为文本而非 HTML", async () => {
		await render(createElement(StreamingText, { text: "```ts\n", active: true }));
		const text = "```ts\nconst answer = 42;\n```\n\n```unknown-language\n<script>alert(1)</script>\n```";
		await render(createElement(StreamingText, { text, active: false }));
		expect(document.querySelector("pre")?.textContent).toContain("const answer = 42;");
		expect(document.querySelector("script")).toBeNull();
		expect(document.body.textContent).toContain("<script>alert(1)</script>");
	});
});
