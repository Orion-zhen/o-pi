import { expect, it } from "vitest";
import type { HostEvent } from "../../../src/protocol/events.ts";
import { AttachmentStore } from "../../../src/host/history/attachment-store.ts";
import { MessageStream } from "../../../src/host/updates/message-stream.ts";
import { assistant } from "../../helpers/transcript-fixtures.ts";
import { sessionSnapshot } from "../../helpers/snapshot-fixture.ts";
import { syncPeer } from "./sync-fixture.ts";

it("取消自动标题后，JSON 增量清除正在生成的状态", async () => {
	const client = syncPeer(), snapshot = sessionSnapshot();
	await client.push({ type: "snapshot", value: { ...snapshot, titleGeneration: "generating" } });
	await client.push({ type: "snapshot", value: snapshot });
	expect(client.snapshot()?.titleGeneration).toBeNull();
});

it("发送窗口满时合并追加，确认后以最后发送状态生成补丁，重连从完整基线继续", async () => {
	const stream = new MessageStream(new AttachmentStore());
	const partial = assistant([{ type: "text", text: "提前生成的其他正文" }], "pending");
	stream.start(partial);
	stream.update({ type: "text_start", contentIndex: 0, partial });
	const initial = { ...sessionSnapshot(), streamingMessage: stream.project() };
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

it.each(["snapshot", "stream"] as const)("同批 %s 校准和后续追加不会被误判为相对旧基线的纯追加", async (type) => {
	const client = syncPeer();
	const initial = { ...sessionSnapshot(), streamingMessage: assistant([{ type: "text", text: "旧正文" }], "pending") };
	await client.push({ type: "snapshot", value: initial });
	const calibrated = assistant([{ type: "text", text: "新" }], "pending");
	const value = assistant([{ type: "text", text: "新正文" }], "pending");
	await client.push(
		type === "snapshot" ? { type, value: { ...initial, streamingMessage: calibrated } }
			: { type, sessionId: initial.sessionId, value: calibrated, appendOnly: false },
		{ type: "stream", sessionId: initial.sessionId, value, appendOnly: true },
	);
	expect(client.snapshot()?.streamingMessage).toEqual(value);
});
