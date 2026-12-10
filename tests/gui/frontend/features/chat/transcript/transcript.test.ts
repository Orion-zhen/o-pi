import { createElement } from "react";
import { projectToolOutput } from "../../../../../../src/gui/shared/messages/tool-output.ts";
import { renderWithMemory } from "../../../../helpers/render.ts";
import { DisclosureMemory } from "../../../../../../src/gui/frontend/ui/disclosure-memory.ts";
import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { ToolActivity } from "../../../../../../src/gui/frontend/features/chat/tools/activity.ts";
import type { TranscriptSource, TranscriptItem } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript-items.ts";
import { transcriptReplies } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript-replies.ts";
import { ToolResult } from "../../../../../../src/gui/frontend/features/chat/tools/tool-results.tsx";
import { ToolActivity as ToolActivityView } from "../../../../../../src/gui/frontend/features/chat/tools/tool-activity.tsx";
import { ParameterValue } from "../../../../../../src/gui/frontend/features/chat/tools/tool-parameters.tsx";
import { Message } from "../../../../../../src/gui/frontend/features/chat/messages/message.tsx";
import { MarkdownText } from "../../../../../../src/gui/frontend/ui/content/markdown.tsx";

import { assistant, call, result, source } from "../../../../helpers/transcript-fixtures.ts";

const transcriptItems = (source: TranscriptSource): TranscriptItem[] => transcriptReplies(source, new Set())
	.flatMap((row) => row.kind === "message" ? [row] : row.items);

describe("聊天活动投影", () => {
	it.each([null, 0])("历史用户正文始终可读，仅展示已知时间 %j", (timestamp) => {
		const html = renderWithMemory(createElement(Message, { value: { role: "user", content: "历史问题", timestamp } }));
		const doc = parseHTML(html).document;
		expect(doc.querySelector(".user-bubble")?.textContent).toBe("历史问题");
		expect(doc.querySelectorAll("time")).toHaveLength(timestamp === null ? 0 : 1);
	});

	it.each([
		[{ fullOutputPath: "/tmp/build.log" }, "完整日志：/tmp/build.log"],
		[{ fullOutputError: "disk full" }, "无法保存完整日志：disk full"],
	] as const)("回放截断的构建输出时显示%s", (log, note) => {
		const html = renderWithMemory(createElement(Message, { value: {
			role: "bashExecution", command: "npm run build", output: "Build completed", exitCode: 0,
			cancelled: false, truncated: true, timestamp: 200, ...log,
		} }));
		expect(html).toContain(`输出已截断，${note}`);
	});

	it("参数生成、执行更新和完成沿用一个节点，不重复展示结果", () => {
		const message = assistant([call]);
		const preparing = transcriptItems(source({ streamingMessage: message, streaming: true }));
		const running = transcriptItems(source({ messages: [message], streaming: true, liveTools: [{ toolCallId: call.id, toolName: "read", args: call.arguments, output: { preview: projectToolOutput("read", { content: [{ type: "text", text: "partial" }] }) } }] }));
		const finished = transcriptItems(source({ messages: [message, result] }));
		expect(preparing).toHaveLength(1);
		expect(running).toHaveLength(1);
		expect(finished).toHaveLength(1);
		expect(preparing[0]).toMatchObject({ key: running[0]?.key, kind: "tool", tool: { state: "preparing" } });
		expect(running[0]).toMatchObject({ key: finished[0]?.key, kind: "tool", tool: { state: "running", output: { preview: { content: [{ text: "partial" }] } } } });
		expect(finished[0]).toMatchObject({ kind: "tool", tool: { state: "completed", output: { preview: { content: result.content, details: result.details } } } });
	});

	it("工具卡片使用持久化执行耗时，缺失耗时不补零", () => {
		const items = transcriptItems(source({ messages: [assistant([call]), { ...result, durationMs: 12 }] }));
		expect(items[0]).toMatchObject({ tool: { durationMs: 12 } });
		if (items[0]?.kind !== "tool") throw new Error("缺少工具活动");
		const doc = parseHTML(renderWithMemory(createElement(ToolActivityView, { tool: items[0].tool }))).document;
		expect(doc.querySelector(".activity-summary")?.textContent).toContain("12 ms");
		const missing = transcriptItems(source({ messages: [assistant([call]), result] }));
		if (missing[0]?.kind !== "tool") throw new Error("缺少工具活动");
		expect(missing[0].tool).not.toHaveProperty("durationMs");
	});

	it("并行结果按调用 ID 关联，不改变说明文字和调用的原始顺序", () => {
		const second = { ...call, id: "read-2", arguments: { path: "other.ts" } };
		const items = transcriptItems(source({ messages: [
			assistant([{ type: "text", text: "检查两个文件" }, call, second]),
			{ ...result, toolCallId: second.id, content: [{ type: "text", text: "second" }] }, result,
			assistant([{ type: "text", text: "检查完成" }], "stop"),
		] }));
		expect(items.map((item) => item.kind)).toEqual(["text", "tool", "tool", "text"]);
		expect(items[1]).toMatchObject({ tool: { id: call.id, output: { preview: { content: [{ text: "file content" }] } } } });
		expect(items[2]).toMatchObject({ tool: { id: second.id, output: { preview: { content: [{ text: "second" }] } } } });
	});

	it("同批调用的部分结果返回后，剩余调用仍显示等待执行", () => {
		const second = { ...call, id: "read-2" };
		const items = transcriptItems(source({ messages: [assistant([call, second]), result], streaming: true }));
		expect(items[0]).toMatchObject({ tool: { state: "completed" } });
		expect(items[1]).toMatchObject({ tool: { state: "pending" } });
	});

	it("思考完成后保持节点，不展示隐藏思考或隐藏扩展消息", () => {
		const thinking = { type: "thinking", thinking: "检查组件边界" } as const;
		const active = transcriptItems(source({ streamingMessage: assistant([thinking]), streaming: true }));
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
		expect(items(assistant([call]), { ...result, isError: true, details: { status: "aborted" } })[0]).toMatchObject({ tool: { state: "stopped" } });
		expect(items(assistant([call]))[0]).toMatchObject({ tool: { state: "unavailable" } });
	});
});

function renderResult(name: string, args: unknown, details: unknown, content: unknown = []) {
	const tool = { id: "tool-1", name, args, state: "completed" as const, output: projectToolOutput(name, { content, details }) };
	return renderWithMemory(createElement(ToolResult, { tool }));
}

describe("工具语义呈现", () => {
	it("成功和失败都默认折叠，失败仍展示错误摘要", () => {
		const tool: ToolActivity = { id: "missing-file", name: "read", args: { path: "missing.ts" }, state: "failed", output: { preview: projectToolOutput("read", { content: [{ type: "text", text: "文件不存在" }], details: { error: { code: "NOT_FOUND", message: "文件不存在" } } }) } };
		const failed = renderWithMemory(createElement(ToolActivityView, { tool }));
		expect(failed).toContain('aria-expanded="false"');
		expect(parseHTML(failed).document.querySelector(".activity-error")?.textContent).toBe("文件不存在");
		const completed = renderWithMemory(createElement(ToolActivityView, { tool: { ...tool, id: call.id, args: call.arguments, state: "completed", output: { preview: projectToolOutput("read", { content: result.content, details: result.details }) } } }));
		expect(completed).toContain('aria-expanded="false"');
	});

	it("子代理卡片在运行时不显示当前工具，结束后显示结果摘要", () => {
		const task = { profile: "scout", task: "检查项目" };
		const base = { agent: task.profile, task: task.task, runId: "subagent-1", warnings: [], durationMs: 10, sessionFile: "child.jsonl" };
		function card(state: "running" | "completed", details: unknown) {
			const tool = { id: base.runId, name: "subagent", args: task, state, output: { preview: projectToolOutput("subagent", { content: [], details }) } };
			return parseHTML(renderWithMemory(createElement(ToolActivityView, { tool }))).document;
		}
		const running = card("running", { ...base, status: "running", currentTool: "read a.ts" });
		const runningCard = running.querySelector(".subagent-task[data-state=running]")?.textContent;
		expect(runningCard).toContain(task.task);
		expect(runningCard).not.toContain("a.ts");
		const completed = card("completed", { ...base, status: "completed", exitCode: 0, output: "检查完成" });
		expect(completed.querySelector(".subagent-task[data-state=completed] .subagent-current")?.textContent).toBe("检查完成");
	});

	it.each([
		["subagent aborted", "stopped", "1 次工具调用"],
		["subagent timed out", "failed", "1 次工具调用 · 1 次失败"],
	] as const)("子任务中断时卡片保留部分输出，回复统计区分取消和失败：%s", (error, state, counts) => {
		const args = { profile: "scout", task: "检查项目" };
		const call = { type: "toolCall", name: "subagent", id: "delegate", arguments: args } as const;
		const details = { agent: args.profile, task: args.task, runId: "child", sessionFile: "child.jsonl", warnings: [], durationMs: 1500,
			status: "completed", exitCode: 1, error, output: "已检查入口文件" };
		const [reply] = transcriptReplies(source({ messages: [assistant([call]), { role: "toolResult", toolCallId: call.id,
			toolName: call.name, isError: true, timestamp: 101, content: [{ type: "text", text: error }], details }] }), new Set());
		if (reply?.kind !== "reply" || reply.items[0]?.kind !== "tool") throw new Error("缺少子代理调用");
		const doc = parseHTML(renderWithMemory(createElement(ToolActivityView, { tool: reply.items[0].tool }))).document;
		expect(doc.querySelector(".subagent-task")?.getAttribute("data-state")).toBe(state);
		expect(doc.querySelector(".subagent-error")?.textContent).toBe(error);
		expect(doc.querySelector(".subagent-current")?.textContent).toBe(details.output);
		expect(reply.process.counts).toBe(counts);
	});

	it.each(["bash", "powershell"])("%s 卡片按命令语言高亮，显示退出码并保留纯文本日志", (name) => {
		const args = { command: "git status" };
		const content = [{ type: "text", text: "# not a heading\n  <script>alert(1)</script>\n\u001b[31merror\u001b[0m" }];
		const tool: ToolActivity = { id: "shell-1", name, args, state: "failed",
			output: { preview: projectToolOutput(name, { content, details: { exit_code: 7 } }) } };
		const memory = new DisclosureMemory();
		memory.set(`tool:${tool.id}`, true);
		const doc = parseHTML(renderWithMemory(createElement(ToolActivityView, { tool }), memory)).document;
		expect(doc.querySelector(".activity-summary")?.textContent).toContain("退出 7");
		expect(doc.querySelector(`pre[aria-label="命令"] code.language-${name}`)?.textContent).toBe(args.command);
		expect(doc.querySelector('pre[aria-label="输出"] code')?.textContent).toBe("# not a heading\n  <script>alert(1)</script>\nerror");
		expect(doc.querySelector("h1, script")).toBeNull();
	});

	it.each(["script.ps1", "module.psm1"])("read 结果按 PowerShell 高亮 %s", (path) => {
		const content = "Get-ChildItem";
		const html = renderResult("read", { path }, { path, total_lines: 1, segments: [{ content, start_line: 1, end_line: 1 }] });
		expect(parseHTML(html).document.querySelector("code.language-powershell")?.textContent).toContain(content);
	});

	it("扩展参数按字段、列表和布尔值显示，字符串 payload 不重新解析", () => {
		const html = renderWithMemory(createElement(ParameterValue, { value: { path: "中文.ts", enabled: true, options: ["first", "second"], payload: '{"keep":"raw"}' } }));
		const doc = parseHTML(html).document;
		expect([...doc.querySelectorAll("dt")].map((field) => field.textContent)).toEqual(["path", "enabled", "options", "payload"]);
		expect(doc.documentElement.textContent).toContain("中文.ts");
		expect(doc.documentElement.textContent).toContain('{"keep":"raw"}');
	});

	it("编辑参数和数组中的嵌套字段保留 schema 原名", () => {
		const doc = parseHTML(renderWithMemory(createElement(ParameterValue, { value: {
			path: "中文.ts", edits: [{ old: "原文", new: "新文", replace_all: true }],
		} }))).document;
		expect([...doc.querySelectorAll("dt")].map((field) => field.textContent)).toEqual(["path", "edits", "old", "new", "replace_all"]);
		expect([...doc.querySelectorAll("dd > span")].map((value) => value.textContent)).toEqual(["中文.ts", "原文", "新文", "是"]);
	});

	it("流式代码块从空围栏到正文均可渲染，未知语言作为文本而非 HTML", () => {
		const render = (text: string) => renderWithMemory(createElement(MarkdownText, { text }));
		expect(() => render("```ts\n")).not.toThrow();
		const html = render("```ts\nconst answer = 42;\n```\n\n```unknown-language\n<script>alert(1)</script>\n```");
		const doc = parseHTML(html).document;
		expect(doc.querySelector("pre")?.textContent).toContain("const answer = 42;");
		expect(doc.querySelector("script")).toBeNull();
		expect(html).toContain("&lt;script&gt;");
	});
});
