import { expect, it } from "vitest";
import { createTestSession } from "../../../../helpers/session-manager.ts";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { SessionTranscript } from "../../../../../src/harness/runtime/host/projection/transcript.ts";
import { assistant } from "../../../../helpers/transcript-fixtures.ts";
import { LiveTools } from "../../../../../src/harness/runtime/host/projection/live-tools.ts";
import { MessagePayloads } from "../../../../../src/harness/runtime/presentation/projection/payloads.ts";

function start<T>(id: string, name: string, args: T, parentToolCallId?: string) {
	return { type: "tool_execution_start" as const, toolCallId: id, toolName: name, args,
		...(parentToolCallId === undefined ? {} : { parentToolCallId }) };
}

it("脚本中命令的在途查询读取最新进度，脚本结算后释放日志", () => {
	const payloads = new MessagePayloads();
	const tools = new LiveTools(payloads);
	const args = { command: "bun test" };
	const nested = { toolCallId: "code/1", toolName: "bash", parentToolCallId: "code" };
	tools.accept(start("code", "codemode", { code: 'await tools.bash({ command: "bun test" });' }));
	tools.accept({ type: "tool_execution_start", ...nested, args });
	const log = Array.from({ length: 3000 }, (_, i) => `PASS src/module-${i}.test.ts`).join("\n");
	const first = { content: [{ type: "text", text: `[running 12.0s]\n\n${log}` }] };
	tools.accept({ type: "tool_execution_update", ...nested, args, partialResult: first });
	const previous = tools.project()[0]?.nestedCalls?.calls[0]?.output?.fullId;
	if (!previous) throw new Error("缺少嵌套进度");
	const latest = { content: [{ type: "text", text: `[running 12.3s]\n\n${log}\nTests passed` }] };
	tools.accept({ type: "tool_execution_update", ...nested, args, partialResult: latest });
	const id = tools.project()[0]?.nestedCalls?.calls[0]?.output?.fullId;
	if (!id) throw new Error("缺少嵌套进度");
	expect(id).not.toBe(previous);
	expect(payloads.toolOutput(previous).content).toEqual(latest.content);
	tools.accept({ type: "tool_execution_end", ...nested, result: { content: [{ type: "text", text: "测试通过" }] }, isError: false, durationMs: 12400 });
	const finished = tools.project()[0]?.nestedCalls?.calls[0];
	expect(finished).toMatchObject({ status: "ok", arguments: args, durationMs: 12400 });
	expect(finished?.output).toBeUndefined();
	expect(payloads.toolOutput(id).content).toEqual(latest.content);
	tools.accept({ type: "tool_execution_end", toolCallId: "code", toolName: "codemode", result: { content: [] }, isError: false });
	expect(tools.size).toBe(0);
	tools.settle("code");
	expect(tools.project()).toEqual([]);
	expect(() => payloads.toolOutput(id)).toThrow("工具结果已失效");
});

it("并行写入和读取结束后，历史沿用完整差异和图片引用", () => {
	const payloads = new MessagePayloads();
	const manager = createTestSession();
	const transcript = new SessionTranscript(manager, payloads);
	const write = start("save", "write", { path: "report.md", content: "x".repeat(70_000) });
	const read = start("image", "read", { path: "image.png" });
	manager.appendMessage(assistant([write, read].map(tool => ({
		type: "toolCall", id: tool.toolCallId, name: tool.toolName, arguments: tool.args,
	}))));
	transcript.accept(write);
	transcript.accept(read);
	const diff = "+1 " + "x".repeat(70_000);
	transcript.accept({ ...write, type: "tool_execution_update", partialResult: { content: [], details: { status: "writing", diff } } });
	const running = transcript.snapshot().liveTools;
	const progress = running[0]?.output?.fullId;
	if (!progress) throw new Error("缺少进度引用");
	const saved: ToolResultMessage = { role: "toolResult", toolCallId: "save", toolName: "write", isError: false, timestamp: 101, durationMs: 12,
		content: [{ type: "text", text: "已写入 report.md" }], details: { diff } };
	const loaded: ToolResultMessage = { role: "toolResult", toolCallId: "image", toolName: "read", isError: false, timestamp: 102,
		content: [{ type: "image", mimeType: "image/png", data: "aW1hZ2U=" }] };
	transcript.accept({ type: "tool_execution_end", toolCallId: "save", toolName: "write",
		result: { content: saved.content, details: saved.details }, isError: false, durationMs: 12 });
	expect(transcript.liveToolCount).toBe(1);
	expect(running[0]?.completion).toBeUndefined();
	transcript.accept({ type: "tool_execution_end", toolCallId: "image", toolName: "read", result: { content: loaded.content }, isError: false });
	const completed = transcript.snapshot().liveTools;
	expect(completed[0]?.completion).toEqual({ isError: false, durationMs: 12 });
	expect(transcript.liveToolCount).toBe(0);
	const full = completed[0]?.output?.fullId;
	if (!full) throw new Error("缺少差异引用");
	expect(payloads.toolOutput(progress)).toEqual(payloads.toolOutput(full));
	expect(payloads.toolOutput(full).details).toEqual({ diff });
	for (const message of [saved, loaded]) {
		transcript.accept({ type: "message_start", message });
		const current = transcript.snapshot().streamingMessage;
		manager.appendMessage(message);
		transcript.accept({ type: "message_end", message });
		expect(transcript.snapshot().entries.at(-1)?.messages[0]).toEqual(current);
	}
	const { entries, liveTools } = transcript.snapshot();
	expect(liveTools).toEqual([]);
	const results = entries.flatMap(entry => entry.messages).filter(message => message.role === "toolResult");
	expect(results.map(result => result.output)).toEqual(completed.map(tool => tool.output));
	const content = results[1]?.output.preview.content;
	const image: unknown = Array.isArray(content) ? content[0] : undefined;
	if (!image || typeof image !== "object" || !("imageId" in image) || typeof image.imageId !== "string") throw new Error("缺少图片引用");
	expect(payloads.image(image.imageId)).toBe("aW1hZ2U=");
});

it("脚本编辑成功后实时显示真实 diff", () => {
	const tools = new LiveTools(new MessagePayloads());
	const args = { path: "a.ts", edits: [{ old: "old", new: "new" }] };
	const diff = "-1 old\n+1 new";
	tools.accept(start("code", "codemode", { code: `await tools.edit(${JSON.stringify(args)});` }));
	tools.accept(start("code/1", "edit", args, "code"));
	tools.accept({ type: "tool_execution_end", toolCallId: "code/1", toolName: "edit", parentToolCallId: "code", durationMs: 12,
		result: { content: [{ type: "text", text: "已修改" }], details: { diff } }, isError: false });
	expect(tools.project()[0]?.nestedCalls).toMatchObject({ complete: false, calls: [{ id: "code/1", status: "ok", durationMs: 12,
		output: { preview: { details: { diff } } } }] });
});

it("脚本中的命令失败时保留错误输出，结果消息到达后释放调用", () => {
	const payloads = new MessagePayloads();
	const tools = new LiveTools(payloads);
	tools.accept(start("code", "codemode", { code: 'await tools.bash({command:"bun test"});' }));
	tools.accept(start("code/1", "bash", { command: "bun test" }, "code"));
	const header = "[exit=1 duration=0.25s output=complete]";
	const result = { content: [{ type: "text" as const, text: header + "\n测试失败\n" + "x".repeat(70_000) }], details: { status: "exited", exit_code: 1 } };
	tools.accept({ type: "tool_execution_end", toolCallId: "code/1", toolName: "bash", parentToolCallId: "code", result, isError: true, durationMs: 250 });
	const call = tools.project()[0]?.nestedCalls?.calls[0];
	expect(call).toMatchObject({ status: "error", durationMs: 250, output: { preview: { content: [], error: header, facts: "退出 1" } } });
	const id = call?.output?.fullId;
	if (!id) throw new Error("缺少错误输出");
	expect(payloads.toolOutput(id)).toMatchObject(result);
	tools.accept({ type: "tool_execution_end", toolCallId: "code", toolName: "codemode", result: { content: [{ type: "text", text: "Script failed" }] }, isError: true });
	expect(tools.project()).toMatchObject([{ completion: { isError: true }, output: { preview: { error: "Script failed" } }, nestedCalls: { calls: [{ status: "error" }] } }]);
	expect(tools.size).toBe(0);
	tools.settle("code");
	expect(tools.project()).toEqual([]);
	expect(() => payloads.toolOutput(id)).toThrow("工具结果已失效");
});
