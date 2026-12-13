import { describe, expect, it } from "vitest";
import { projectToolOutput } from "../../../src/host/history/tool-output.ts";
import type { TextContent } from "@earendil-works/pi-ai";
import { prepareTranscript, transcriptReplies } from "../../../src/client/chat/replies.ts";
import { assistant, call, manualSkill, result, shell, source, text, thinking, user } from "../../helpers/transcript-fixtures.ts";

const phase = (value: string, phase: "commentary" | "final_answer"): TextContent => ({
	...text(value), textSignature: JSON.stringify({ v: 1, id: `msg-${phase}`, phase }),
});
const replies = (value: ReturnType<typeof source>) => transcriptReplies(value, new Set()).filter((row) => row.kind === "reply");

describe("回复分组和状态", () => {
	it("流式接续时保留历史状态、裁剪标记和消息索引", () => {
		const snapshot = source({ messages: [user, assistant([call]), result, { ...user, content: "继续", timestamp: 2 }],
			streamingMessage: assistant([text("正在检查")], "pending"), streaming: true });
		const project = prepareTranscript(snapshot.messages, snapshot.models, new Set([call.id]));
		const rows = project(snapshot);
		expect(rows[1]).toMatchObject({ state: "continued", items: [{ pruned: true }] });
		expect(rows[3]).toMatchObject({ state: "running", messageIndices: [4], items: [{ text: "正在检查" }] });
		const next = project({ ...snapshot, streamingMessage: assistant([text("正在检查文件")], "pending") });
		expect(next[1]).toBe(rows[1]);
		expect(next[3]).toMatchObject({ items: [{ text: "正在检查文件" }] });
	});

	it("导入的工具结果跨过消息分组时仍只关联到原调用一次", () => {
		const snapshot = source({ messages: [user, assistant([call]), manualSkill, result, assistant([text("完成")], "stop")] });
		const project = prepareTranscript(snapshot.messages, snapshot.models, new Set());
		const tools = project(snapshot).flatMap(row => row.kind === "reply" ? row.items : []).filter(item => item.kind === "tool");
		expect(tools).toMatchObject([{ messageIndex: 1, tool: { id: call.id, state: "completed", args: call.arguments } }]);
	});

	it("导入会话不同轮次复用调用 ID 时，各自显示本轮工具结果", () => {
		const next = { ...call, arguments: { path: "other.ts" } };
		const snapshot = source({ messages: [user, assistant([call]), result, { ...user, timestamp: 2 },
			assistant([next]), { ...result, content: [text("other content")] }] });
		const rows = prepareTranscript(snapshot.messages, snapshot.models, new Set())(snapshot);
		const tools = rows.flatMap(row => row.kind === "reply" ? row.items : []).filter(item => item.kind === "tool");
		expect(tools.map(({ tool }) => tool.output?.preview.content)).toEqual([result.content, [text("other content")]]);
	});

	it.each([false, true])("并行读取时先完成的结果立即显示状态和耗时（失败 %s）", (isError) => {
		const second = { ...call, id: "read-2", arguments: { path: "other.ts" } };
		const output = { preview: projectToolOutput("read", isError ? { content: [text("File not found")] } : result, isError) };
		const snapshot = source({ messages: [user, assistant([call, second])], streaming: true,
			liveTools: [{ toolCallId: call.id, output: undefined }, { toolCallId: second.id, output, completion: { isError, durationMs: 12 } }],
		});
		expect(replies(snapshot)[0]?.items).toMatchObject([
			{ tool: { id: call.id, state: "running" } },
			{ tool: { id: second.id, state: isError ? "failed" : "completed", durationMs: 12, output } },
		]);
	});

	it("嵌套调用附着父工具，完成后从 SDK 记录恢复而不伪造工具结果", () => {
		const parent = { type: "toolCall", name: "codemode", id: "code-1", arguments: { code: 'await tools.read({path: "a.ts"})' } } as const;
		const pending = replies(source({ messages: [user, assistant([parent])], streaming: true,
			liveTools: [{ toolCallId: parent.id, output: undefined,
				nestedCalls: { complete: false, calls: [{ id: "code-1/1", name: "read", arguments: { path: "a.ts" }, status: "unfinished" }] } }],
		}));
		expect(pending[0]?.items).toMatchObject([
			{ tool: { id: "code-1", nestedCalls: { calls: [{ id: "code-1/1", name: "read", status: "unfinished" }] } } },
		]);
		const history = source({ messages: [user, assistant([parent]), {
			...result, toolCallId: "code-1", toolName: "codemode",
			nestedCalls: { complete: false, calls: [{ id: "code-1/1", name: "read", status: "error", error: "File not found", durationMs: 12 }] },
		}, assistant([text("完成")], "stop")] });
		expect(replies(history)[0]?.items.filter((item) => item.kind === "tool")).toMatchObject([
			{ tool: { nestedCalls: { complete: false, calls: [{ status: "error" }] } } },
		]);
	});

	it("阶段标记区分同一条消息中的 commentary 和 final_answer", () => {
		const reply = assistant([phase("已经找到原因", "commentary"), phase("最终报告", "final_answer")], "stop");
		const rows = replies(source({ messages: [user, reply] }));
		expect(rows[0]?.items).toMatchObject([
			{ kind: "text", text: "已经找到原因", answer: false },
			{ kind: "text", text: "最终报告", answer: true },
		]);
	});

	it("整轮结束才折叠外层，旧字符串签名仍能显示", () => {
		const reply = assistant([{ ...text("最终正文"), textSignature: "msg_legacy" }], "stop");
		expect(replies(source({ messages: [user], streamingMessage: reply, streaming: true }))[0]?.state).toBe("running");
		expect(replies(source({ messages: [user, reply], streaming: true }))[0]?.state).toBe("running");
		expect(replies(source({ messages: [user, reply] }))[0]?.state).toBe("completed");
	});

	it("每条用户消息独立分组，只有最后一组处于生成中", () => {
		const rows = replies(source({ messages: [user, assistant([text("第一份回复")], "stop"),
			{ ...user, content: "继续检查", timestamp: 2 }], streamingMessage: assistant([thinking], "pending"), streaming: true }));
		expect(rows).toHaveLength(2);
		expect(rows[0]).toMatchObject({ state: "completed" });
		expect(rows[1]).toMatchObject({ state: "running", lastAnswer: undefined });
		expect(rows[0]?.key).not.toBe(rows[1]?.key);
	});

	it.each([false, true])("引导接续结束追踪，不把工具返回错误（%s）当成阶段失败", (isError) => {
		const messages = [user, assistant([thinking, text("先检查"), call]), { ...result, isError }];
		const running = replies(source({ messages, streaming: true }));
		expect(running[0]).toMatchObject({ state: "running" });
		const nextUser = { ...user, content: "只检查样式", timestamp: 2 };
		const continued = replies(source({ messages: [...messages, nextUser], streaming: true }));
		expect(continued).toHaveLength(2);
		expect(continued[0]).toMatchObject({ key: running[0]?.key, state: "continued", lastAnswer: undefined });
		expect(continued[1]).toMatchObject({ state: "running" });
		const history = replies(source({ messages: [...messages, nextUser, assistant([text("检查完成")], "stop")] }));
		expect(history.map((row) => row.state)).toEqual(["continued", "completed"]);
	});

	it("模型返回空消息后追加用户消息，仍保留未完成状态", () => {
		const rows = replies(source({ messages: [user, assistant([call]), result, assistant([], "stop"),
			{ ...user, content: "继续", timestamp: 2 }], streaming: true }));
		expect(rows[0]).toMatchObject({ state: "incomplete" });
	});

	it("连续引导不生成空的历史过程，只有最后一个阶段需要追踪", () => {
		const rows = transcriptReplies(source({ messages: [user, assistant([thinking, call]), result,
			{ ...user, content: "先检查样式", timestamp: 2 }, { ...user, content: "不要改代码", timestamp: 3 }], streaming: true }), new Set());
		expect(rows.map((row) => row.kind)).toEqual(["message", "reply", "message", "message", "reply"]);
		expect(rows.filter((row) => row.kind === "reply").map((row) => row.state)).toEqual(["continued", "running"]);
	});

	it("仅有中途说明的正常阶段也能接续，不提升为最终正文", () => {
		const rows = replies(source({ messages: [user, assistant([phase("继续检查", "commentary")], "stop"),
			{ ...user, content: "换个方向", timestamp: 2 }], streaming: true }));
		expect(rows[0]).toMatchObject({ state: "continued", lastAnswer: undefined });
	});

	it.each([
		["aborted", "stopped"],
		["error", "failed"],
		["length", "incomplete"],
	] as const)("后续提问不掩盖 %s 状态和已生成的部分正文", (reason, state) => {
		const message = { ...assistant([thinking, text("部分正文")], reason), ...(reason === "error" && { errorMessage: "连接中断" }) };
		const [previous] = replies(source({ messages: [user, message, { ...user, content: "继续", timestamp: 200 }], streaming: true }));
		expect(previous).toMatchObject({ state, lastAnswer: { text: "部分正文" }, error: message.errorMessage });
		expect(previous?.items.some((item) => item.kind === "error")).toBe(false);
	});

	it("缺失或中止的工具结果不因后续用户消息而被标为正常接续", () => {
		const aborted = { ...result, toolCallId: shell.id, toolName: shell.name, isError: true, details: { status: "aborted" } };
		for (const results of [[], [aborted]]) {
			const rows = replies(source({ messages: [user, assistant([shell]), ...results,
				{ ...user, content: "换个方向", timestamp: 2 }], streaming: true }));
			expect(rows[0]).toMatchObject({ state: "incomplete" });
		}
	});

	it("重试期间不把失败的片段当最终回复，恢复后将旧错误归入过程", () => {
		const failed = { ...assistant([text("失败前的部分")], "error"), errorMessage: "暂时不可用" };
		const retrying = replies(source({ messages: [user, failed], retrying: true }));
		expect(retrying[0]).toMatchObject({ state: "running", retrying: true, lastAnswer: undefined });
		const completed = replies(source({ messages: [user, failed, assistant([text("重试完成")], "stop")] }));
		expect(completed[0]).toMatchObject({ key: retrying[0]?.key, state: "completed", error: undefined });
		expect(completed[0]?.items).toContainEqual(expect.objectContaining({ kind: "error", text: "暂时不可用" }));
	});

	it("仅有 commentary 的回复不会被标为最终报告", () => {
		expect(replies(source({ messages: [user, assistant([phase("仍在检查", "commentary")], "stop")] }))[0])
			.toMatchObject({ state: "incomplete", lastAnswer: undefined, items: [{ text: "仍在检查", answer: false }] });
	});

	it("连续手动加载分别显示，重复加载也不生成或修改模型回复", () => {
		const duplicate = { ...manualSkill, timestamp: 201, content: '<invoked_skill root="skill://development"/>', details: { ...manualSkill.details, deduplicated: true, chars: 0 } };
		const rows = transcriptReplies(source({ messages: [user, assistant([text("任务完成")], "stop"), manualSkill, duplicate] }), new Set());
		expect(rows.map((row) => row.kind)).toEqual(["message", "reply", "message", "message"]);
		expect(rows[1]).toMatchObject({ state: "completed", process: { count: 0 }, messageIndices: [1] });
		expect(rows.slice(2)).toMatchObject([{ message: manualSkill }, { message: duplicate }]);
	});

	it("用户 Shell 和压缩摘要不折入上一份模型回复", () => {
		const rows = transcriptReplies(source({ messages: [
			{ role: "compactionSummary", summary: "历史摘要", tokensBefore: 1000, timestamp: 0 }, user,
			assistant([text("报告")], "stop"),
			{ role: "bashExecution", command: "pwd", output: "/workspace", exitCode: 0, cancelled: false, truncated: false, timestamp: 200 },
		] }), new Set());
		expect(rows.map((row) => row.kind)).toEqual(["message", "message", "reply", "message"]);
	});
});
