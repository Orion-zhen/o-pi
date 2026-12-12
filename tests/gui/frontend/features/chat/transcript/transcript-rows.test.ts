import { createElement, useLayoutEffect } from "react";
import { projectToolOutput } from "../../../../../../src/gui/shared/messages/tool-output.ts";
import { useReactFixture } from "../../../../helpers/react-fixture.ts";
import { beforeEach, describe, expect, it } from "vitest";
import { SKILL_CONTEXT_MESSAGE } from "../../../../../../src/harness/context/skills/types.ts";
import { useTranscriptRows } from "../../../../../../src/gui/frontend/features/chat/transcript/use-transcript-rows.ts";
import type { TranscriptSource } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript-items.ts";
import type { TranscriptRow } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript-replies.ts";
import { assistant, call, result, source } from "../../../../helpers/transcript-fixtures.ts";

const user = { role: "user", content: "检查文件", timestamp: 1 } as const;
const skill = { role: "custom", customType: SKILL_CONTEXT_MESSAGE, content: "技能正文", display: true, timestamp: 2 } as const;
const pruned = new Set<string>();
const renderRoot = useReactFixture();
let rows: TranscriptRow[];

function Projection({ source }: { source: TranscriptSource }) {
	const value = useTranscriptRows(source, pruned);
	useLayoutEffect(() => { rows = value; }, [value]);
	return null;
}
const render = async (source: TranscriptSource) => {
	await renderRoot(createElement(Projection, { source }));
};
const tools = () => rows.flatMap((row) => row.kind === "reply" ? row.items.filter((item) => item.kind === "tool") : []);

beforeEach(() => {
	rows = [];
});

describe("流式历史分组", () => {
	it("只有压缩状态变化时更新当前回复，结束后恢复且不重建历史", async () => {
		const initial = source({ messages: [user, assistant([{ type: "text", text: "上一轮" }], "stop"),
			{ ...user, timestamp: 200 }, assistant([{ type: "text", text: "本轮完成" }], "stop")] });
		await render(initial);
		const history = rows[1];
		await render({ ...initial, compacting: { kind: "compaction", retry: null } });
		expect(rows.at(-1)).toMatchObject({ state: "running", compacting: { kind: "compaction", retry: null } });
		expect(rows[1]).toBe(history);
		await render(initial);
		expect(rows.at(-1)).toMatchObject({ state: "completed", compacting: false });
		expect(rows[1]).toBe(history);
	});

	it("已中止且没有结果的历史调用不随下一轮流式正文重新投影", async () => {
		const initial = source({ messages: [user, assistant([call], "aborted"), { ...user, content: "下一轮", timestamp: 3 }], streaming: true });
		await render(initial);
		const history = rows[1];
		expect(history).toMatchObject({ kind: "reply", state: "stopped", items: [{ tool: { id: call.id, state: "stopped" } }] });
		for (const text of ["继续", "继续检查"]) {
			await render({ ...initial, streamingMessage: assistant([{ type: "text", text }], "stop") });
			expect(rows[1]).toBe(history);
		}
	});

	it("技能消息之后仍关联之前的在途调用，进度更新不产生重复工具", async () => {
		const initial = source({ messages: [user, assistant([call]), skill], streaming: true });
		await render(initial);
		for (const text of ["读取中", "正在完成"]) {
			await render({ ...initial, liveTools: [{ toolCallId: call.id, toolName: call.name, args: call.arguments,
				output: { preview: projectToolOutput("read", { content: [{ type: "text", text }] }) } }] });
			expect(tools()).toHaveLength(1);
			expect(tools()[0]).toMatchObject({ tool: { id: call.id, state: "running", output: { preview: { content: [{ text }] } } } });
		}
		await render(source({ messages: [user, assistant([call]), skill, result, assistant([{ type: "text", text: "完成" }], "stop")] }));
		expect(tools()).toHaveLength(1);
		expect(tools()[0]).toMatchObject({ tool: { id: call.id, state: "completed" } });
	});
});
