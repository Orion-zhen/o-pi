import { describe, expect, it } from "vitest";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { TranscriptSource, TranscriptItem } from "../../../src/client/chat/items.ts";
import { assistant, call, result, shell, source, transcriptRows } from "../../helpers/transcript-fixtures.ts";

const transcriptItems = (source: TranscriptSource): TranscriptItem[] => transcriptRows(source)
	.flatMap((row) => row.kind === "message" ? [row] : row.items);

describe("聊天活动投影", () => {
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

	it("工具结果提交时原调用直接显示输出，不重复展示", () => {
		const items = transcriptItems(source({ messages: [assistant([call])], streaming: true, streamingMessage: result }));
		expect(items).toMatchObject([{ kind: "tool", tool: { id: call.id, state: "completed", output: { preview: { content: result.content } } } }]);
	});

	it("区分失败、取消和无结果，不把未执行的历史标为成功", () => {
		const items = (message: AssistantMessage, output?: ToolResultMessage) => transcriptItems(source({ messages: output ? [message, output] : [message] }));
		expect(items(assistant([call]), { ...result, isError: true })[0]).toMatchObject({ tool: { state: "failed" } });
		expect(items(assistant([call], "aborted"))[0]).toMatchObject({ tool: { state: "stopped" } });
		expect(items(assistant([call]))[0]).toMatchObject({ tool: { state: "unavailable" } });
	});
});
