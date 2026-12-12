import { expect, it } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { MessagePayloads } from "../../../../../src/harness/runtime/presentation/projection/payloads.ts";
import { MessageStream } from "../../../../../src/harness/runtime/host/projection/stream.ts";
import { assistant, call } from "../../../../helpers/transcript-fixtures.ts";

function projected(stream: MessageStream): AssistantMessage {
	const value = stream.project();
	if (value?.role !== "assistant") throw new Error("缺少模型消息");
	return value;
}

it("共享 partial 提前变化也只消费已到达的正文 delta，结束事件校准全文", () => {
	const stream = new MessageStream(new MessagePayloads());
	const partial = assistant([{ type: "text", text: "已提前生成的全文" }], "pending");
	stream.start(partial);
	expect(projected(stream).content).toEqual([]);
	stream.update({ type: "text_start", contentIndex: 0, partial });
	expect(projected(stream).content).toEqual([{ type: "text", text: "" }]);
	expect(stream.update({ type: "text_delta", contentIndex: 0, delta: "你", partial })).toBe(true);
	const first = projected(stream);
	partial.content[0] = { type: "text", text: "另一个权威结果", textSignature: "final" };
	partial.usage.output = 99;
	expect(stream.project()).toBe(first);
	stream.update({ type: "text_delta", contentIndex: 0, delta: "好", partial });
	expect(projected(stream).content).toEqual([{ type: "text", text: "你好" }]);
	expect(first.content).toEqual([{ type: "text", text: "你" }]);
	expect(first.usage.output).toBe(1);
	expect(stream.update({ type: "text_end", contentIndex: 0, content: "最终正文", partial })).toBe(false);
	expect(projected(stream).content).toEqual([{ type: "text", text: "最终正文", textSignature: "final" }]);
	expect(projected(stream).usage.output).toBe(99);
});

it("正文后生成工具参数，旧快照保持不变", () => {
	const stream = new MessageStream(new MessagePayloads());
	const partial = assistant([{ type: "text", text: "先检查文件" }], "pending");
	stream.start(partial);
	stream.update({ type: "text_start", contentIndex: 0, partial });
	stream.update({ type: "text_end", contentIndex: 0, content: "先检查文件", partial });
	const args: Record<string, string> = {};
	partial.content.push({ ...call, arguments: args });
	stream.update({ type: "toolcall_start", contentIndex: 1, partial });
	const initial = projected(stream);
	args.path = "a.ts";
	stream.update({ type: "toolcall_delta", contentIndex: 1, delta: '{"path":"a.ts"}', partial });
	stream.update({ type: "toolcall_end", contentIndex: 1, toolCall: { ...call, arguments: args }, partial });
	expect(projected(stream).content).toEqual([{ type: "text", text: "先检查文件" }, { ...call, arguments: { path: "a.ts" } }]);
	expect(initial.content).toEqual([{ type: "text", text: "先检查文件" }, { ...call, arguments: {} }]);
});

it("后台只累计当前块，恢复读取时得到完整正文，结束与新消息不复用旧内容", () => {
	const stream = new MessageStream(new MessagePayloads());
	const partial = assistant([{ type: "thinking", thinking: "未来的思考" }], "pending");
	stream.start(partial);
	stream.update({ type: "thinking_start", contentIndex: 0, partial });
	for (const delta of ["先", "检查", "文件"]) stream.update({ type: "thinking_delta", contentIndex: 0, delta, partial });
	expect(projected(stream).content).toEqual([{ type: "thinking", thinking: "先检查文件" }]);
	stream.update({ type: "thinking_end", contentIndex: 0, content: "先检查文件", partial });
	partial.content.push({ type: "text", text: "检查完成" });
	stream.update({ type: "text_start", contentIndex: 1, partial });
	stream.update({ type: "text_delta", contentIndex: 1, delta: "检查完成", partial });
	expect(projected(stream).content).toEqual([{ type: "thinking", thinking: "先检查文件" }, { type: "text", text: "检查完成" }]);
	stream.end();
	expect(stream.project()).toBeNull();
	const redacted = assistant([{ type: "thinking", thinking: "redacted", redacted: true }], "pending");
	stream.start(redacted);
	stream.update({ type: "thinking_start", contentIndex: 0, partial: redacted });
	expect(projected(stream).content).toEqual(redacted.content);
	stream.start({ role: "user", content: "下一轮", timestamp: 200 });
	expect(stream.project()).toEqual({ role: "user", content: "下一轮", timestamp: 200 });
});
