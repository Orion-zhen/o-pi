import { describe, expect, it } from "vitest";
import type { TextContent } from "@earendil-works/pi-ai";
import { prepareTranscript } from "../../../src/client/chat/replies.ts";
import { projectToolOutput } from "../../../src/host/history/tool-output.ts";
import { assistant, call, manualSkill, result, shell, source, text, thinking, user } from "../../helpers/transcript-fixtures.ts";

function transcript(input: Parameters<typeof source>[0]) {
	const snapshot = source(input);
	return prepareTranscript(snapshot.messages, snapshot.models)(snapshot);
}

const phase = (value: string, phase: "commentary" | "final_answer"): TextContent => ({
	...text(value), textSignature: JSON.stringify({ v: 1, id: `msg-${phase}`, phase }),
});
const commentary = { ...assistant([phase("继续检查", "commentary")], "stop"), api: "openai-responses" };
const followUp = { ...user, content: "继续", timestamp: 200 };

describe("工具执行", () => {
	it("并行读取先完成的结果立即可见，串行命令等待整组读取结束", () => {
		const second = { ...call, id: "read-2", arguments: { path: "other.ts" } };
		const output = { preview: projectToolOutput("read", result, false) };
		const rows = transcript({ messages: [user, assistant([call, second, shell])], streaming: true,
			liveTools: [{ toolCallId: call.id, output: undefined }, { toolCallId: second.id, output, isError: false, durationMs: 12 }],
		});
		expect(rows[1]).toMatchObject({ items: [
			{ tool: { id: call.id, state: "running" } },
			{ tool: { id: second.id, state: "completed", durationMs: 12, output } },
			{ tool: { id: shell.id, state: "pending" } },
		] });
	});

	it("脚本运行和回放时，嵌套调用只在父工具内展示", () => {
		const parent = { type: "toolCall", name: "codemode", id: "code-1", arguments: { code: 'text(await tools.read({path: "app.ts"}))' } } as const;
		const nested = { id: "code-1/1", name: "read", arguments: { path: "app.ts" } };
		const messages = [user, assistant([parent])];
		const running = transcript({ messages, streaming: true, liveTools: [{ toolCallId: parent.id, output: undefined,
			nestedCalls: { complete: false, calls: [{ ...nested, status: "unfinished" }] } }] });
		expect(running[1]).toMatchObject({ items: [{ tool: { nestedCalls: { calls: [{ name: "read", status: "unfinished" }] } } }] });
		const history = transcript({ messages: [...messages, { ...result, toolCallId: parent.id, toolName: parent.name,
			nestedCalls: { complete: true, calls: [{ ...nested, status: "ok", durationMs: 12 }] },
		}, assistant([text("完成")], "stop")] });
		expect(history[1]).toMatchObject({ items: [{ tool: { nestedCalls: { calls: [{ status: "ok", durationMs: 12 }] } } }, { text: "完成" }] });
	});
});

describe("回复分组和状态", () => {
	it("阶段标记区分过程说明和最终正文", () => {
		const reply = { ...commentary, content: [...commentary.content, phase("最终报告", "final_answer")] };
		const rows = transcript({ messages: [user, reply] });
		expect(rows[1]).toMatchObject({ state: "completed", items: [
			{ text: "继续检查", answer: false }, { text: "最终报告", answer: true },
		] });
	});

	it("工具报错后连续引导，上一轮标记为接续，仅最后一条引导等待回复", () => {
		const rows = transcript({ messages: [user, assistant([thinking, call]), { ...result, isError: true, content: [text("文件不存在")] },
			{ ...user, content: "先检查样式", timestamp: 200 }, { ...user, content: "不要改代码", timestamp: 300 }], streaming: true });
		expect(rows).toMatchObject([
			{ kind: "message" }, { state: "continued", items: [{ kind: "thinking" }, { tool: { state: "failed" } }] },
			{ kind: "message" }, { kind: "message" }, { state: "running" },
		]);
	});

	it("用户追问可以接续过程说明，但空回复仍为未完成", () => {
		const previous = (reply: typeof commentary) => transcript({ messages: [user, reply, followUp], streaming: true })[1];
		expect(previous(commentary)).toMatchObject({ state: "continued", lastAnswer: undefined });
		expect(previous(assistant([], "stop"))).toMatchObject({ state: "incomplete", lastAnswer: undefined });
	});

	it.each([
		["aborted", "stopped"],
		["error", "failed"],
		["length", "incomplete"],
	] as const)("后续提问不掩盖 %s 状态和已生成的部分正文", (reason, state) => {
		const message = { ...assistant([text("部分正文")], reason), ...(reason === "error" && { errorMessage: "连接中断" }) };
		const rows = transcript({ messages: [user, message, followUp], streaming: true });
		expect(rows[1]).toMatchObject({ state, lastAnswer: { text: "部分正文" }, error: message.errorMessage });
	});

	it("历史中未返回结果或已中止的命令不算正常接续", () => {
		const aborted = { ...result, toolCallId: shell.id, toolName: shell.name, isError: true, details: { status: "aborted" } };
		for (const results of [[], [aborted]]) {
			const rows = transcript({ messages: [user, assistant([shell]), ...results, followUp], streaming: true });
			expect(rows[1]).toMatchObject({ state: "incomplete", items: [{ tool: { state: results.length ? "stopped" : "unavailable" } }] });
		}
	});

	it("回放历史时略过隐藏扩展和脱敏思考，保留可见通知和工具结果", () => {
		const notice = { role: "custom" as const, customType: "notice", content: "已加载", display: true, timestamp: 1 };
		const hidden = { ...notice, customType: "plan-mode", content: "只读模式", display: false };
		const rows = transcript({ messages: [notice, user, hidden, assistant([{ ...thinking, redacted: true }, call]), result,
			assistant([text("完成")], "stop")] });
		expect(rows).toMatchObject([
			{ kind: "message", message: notice }, { kind: "message", message: user },
			{ kind: "reply", items: [{ tool: { state: "completed" } }, { text: "完成" }] },
		]);
	});

	it("压缩摘要、手动加载的技能和用户 Shell 独立于模型回复", () => {
		const rows = transcript({ messages: [
			{ role: "compactionSummary", summary: "历史摘要", tokensBefore: 1000, timestamp: 0 }, user,
			assistant([text("报告")], "stop"), manualSkill,
			{ role: "bashExecution", command: "pwd", output: "/workspace", exitCode: 0, cancelled: false, truncated: false, timestamp: 300 },
		] });
		expect(rows.map(row => row.kind)).toEqual(["message", "message", "reply", "message", "message"]);
	});
});
