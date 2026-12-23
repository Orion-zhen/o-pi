import { expect, it } from "vitest";
import type { HostEvent } from "../../../src/protocol/events.ts";
import { AttachmentStore } from "../../../src/host/history/attachment-store.ts";
import { MessageStream } from "../../../src/host/updates/message-stream.ts";
import { assistant, text } from "../../helpers/transcript-fixtures.ts";
import { sessionSnapshot } from "../../helpers/snapshot-fixture.ts";
import { syncPeer } from "./sync-fixture.ts";

const generating = { ...sessionSnapshot(), running: true, streaming: true, canChangeSession: false };

it("取消自动标题后，JSON 增量清除正在生成的状态", async () => {
	const client = syncPeer(), snapshot = sessionSnapshot();
	await client.push({ type: "snapshot", value: { ...snapshot, titleGeneration: "generating" } });
	await client.push({ type: "snapshot", value: snapshot });
	expect(client.snapshot()?.titleGeneration).toBeNull();
});

it("发送窗口满时合并追加，确认后以最后发送状态生成补丁，重连从完整基线继续", async () => {
	const stream = new MessageStream(new AttachmentStore());
	const partial = assistant([text("")], "pending");
	stream.start(partial);
	stream.update({ type: "text_start", contentIndex: 0, partial });
	const initial = { ...generating, streamingMessage: stream.project() };
	const client = syncPeer();
	await client.push({ type: "snapshot", value: initial });
	function append(delta: string): HostEvent {
		const appendOnly = stream.update({ type: "text_delta", contentIndex: 0, delta, partial });
		return { type: "stream", sessionId: initial.sessionId, value: stream.project(), appendOnly };
	}
	for (let index = 0; index < 12; index++) await client.push(append("x"));
	expect(client.frames).toHaveLength(4);
	await client.acknowledge(4);
	expect(client.frames).toHaveLength(5);
	expect(client.snapshot()?.streamingMessage).toEqual(stream.project());
	expect(client.frames.at(-1)?.events).toMatchObject([{ type: "patch", streamingMessage: { kind: "content", blocks: [{ index: 0, field: "text", delta: "x".repeat(9) }] } }]);
	const reconnect = syncPeer();
	await reconnect.push({ type: "snapshot", value: { ...initial, streamingMessage: stream.project() } });
	const event = append("尾部");
	await Promise.all([client.push(event), reconnect.push(event)]);
	expect(client.snapshot()?.streamingMessage).toEqual(reconnect.snapshot()?.streamingMessage);
	stream.end();
	await client.push({ type: "snapshot", value: { ...initial, streamingMessage: stream.project() } });
	expect(client.snapshot()?.streamingMessage).toBeNull();
});

it("远端会话离线时只读历史，恢复连接后重新发送完整快照", async () => {
	const client = syncPeer();
	const snapshot = { ...sessionSnapshot(), cwd: "ssh://dev/work" };
	const { sessionId, name, entries, contextEntryIds, leafId } = snapshot;
	await client.push({ type: "snapshot", value: snapshot });
	const offline = { type: "offlineHistory", value: { sessionId, name, entries, contextEntryIds, leafId, connectionError: "连接失败" } } as const;
	await client.push(offline);
	expect(client.events.at(-1)).toEqual(offline);
	await client.push({ type: "snapshot", value: snapshot });
	expect(client.frames.at(-1)?.events).toEqual([{ type: "snapshot", value: snapshot }]);
});

it("切换到生成中的会话时首帧合并同批正文，后续追加使用新基线", async () => {
	const client = syncPeer();
	const first = { ...generating, streamingMessage: assistant([text("旧内容")], "pending") };
	const second = { ...first, sessionId: "second", streamingMessage: assistant([text("新")], "pending") };
	const append = (value: string): HostEvent => ({
		type: "stream", sessionId: second.sessionId, appendOnly: true, value: assistant([text(value)], "pending"),
	});
	await client.push({ type: "snapshot", value: first });
	await client.push({ type: "snapshot", value: second }, append("新内容"));
	expect(client.frames.at(-1)?.events).toMatchObject([{ type: "snapshot", value: { sessionId: second.sessionId, streamingMessage: { content: [text("新内容")] } } }]);
	await client.push(append("新内容续写"));
	expect(client.snapshot()?.streamingMessage).toEqual(assistant([text("新内容续写")], "pending"));
});

it.each(["snapshot", "stream"] as const)("同批 %s 校准和后续追加不会被误判为相对旧基线的纯追加", async (type) => {
	const client = syncPeer();
	const initial = { ...generating, streamingMessage: assistant([text("旧正文")], "pending") };
	await client.push({ type: "snapshot", value: initial });
	const calibrated = assistant([text("更正正文"), text("")], "pending");
	const value = assistant([text("更正正文"), text("第二段")], "pending");
	await client.push(
		type === "snapshot" ? { type, value: { ...initial, streamingMessage: calibrated } }
			: { type, sessionId: initial.sessionId, value: calibrated, appendOnly: false },
		{ type: "stream", sessionId: initial.sessionId, value, appendOnly: true },
	);
	expect(client.snapshot()?.streamingMessage).toEqual(value);
});
