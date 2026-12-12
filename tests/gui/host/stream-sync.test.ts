import { expect, it } from "vitest";
import type { HostEvent } from "../../../src/harness/runtime/presentation/protocol/events.ts";
import type { SessionSnapshot } from "../../../src/harness/runtime/presentation/protocol/state.ts";
import { GuiChannel } from "../../../src/gui/host/channel.ts";
import { MessagePayloads } from "../../../src/harness/runtime/presentation/projection/payloads.ts";
import { MessageStream } from "../../../src/harness/runtime/host/projection/stream.ts";
import { GuiReceiver, type GuiDelivery, type GuiFrame } from "../../../src/gui/shared/protocol/sync.ts";
import { assistant } from "../../helpers/transcript-fixtures.ts";
import { sessionSnapshot } from "../../helpers/snapshot-fixture.ts";

function peer() {
	const receiver = new GuiReceiver();
	const frames: GuiFrame[] = [];
	let snapshot: SessionSnapshot | null = null;
	const channel = new GuiChannel((delivery) => {
		const wire = JSON.parse(JSON.stringify(delivery)) as GuiDelivery;
		if (wire.kind !== "frame") throw new Error("不应收到通知");
		frames.push(wire);
		for (const event of wire.events) {
			const received = receiver.accept(event);
			if (received.type === "snapshot") snapshot = received.value;
		}
	});
	return { channel, frames, snapshot: () => snapshot, push: async (event: HostEvent) => { channel.accept(event); await Promise.resolve(); } };
}

it("取消自动标题后，JSON 增量清除正在生成的状态", async () => {
	const client = peer(), snapshot = sessionSnapshot();
	try {
		await client.push({ type: "snapshot", value: { ...snapshot, titleGeneration: "generating" } });
		await client.push({ type: "snapshot", value: snapshot });
		expect(client.snapshot()?.titleGeneration).toBeNull();
	} finally { client.channel.close(); }
});

it("发送窗口满时合并追加，确认后以最后发送状态生成补丁，重连从完整基线继续", async () => {
	const stream = new MessageStream(new MessagePayloads());
	const partial = assistant([{ type: "text", text: "提前生成的其他正文" }], "pending");
	stream.start(partial);
	stream.update({ type: "text_start", contentIndex: 0, partial });
	const initial = { ...sessionSnapshot(), streamingMessage: stream.project() };
	const client = peer(), reconnect = peer();
	try {
		await client.push({ type: "snapshot", value: initial });
		for (let index = 0; index < 12; index++) {
			const appendOnly = stream.update({ type: "text_delta", contentIndex: 0, delta: "x", partial });
			await client.push({ type: "stream", sessionId: initial.sessionId, value: stream.project(), appendOnly });
		}
		expect(client.frames).toHaveLength(4);
		client.channel.acknowledge(4);
		await Promise.resolve();
		expect(client.frames).toHaveLength(5);
		expect(client.snapshot()?.streamingMessage).toEqual(stream.project());
		expect(client.frames.at(-1)?.events).toMatchObject([{ type: "patch", streamingMessage: { kind: "content", blocks: [{ index: 0, field: "text", delta: "x".repeat(9) }] } }]);
		await reconnect.push({ type: "snapshot", value: { ...initial, streamingMessage: stream.project() } });
		const appendOnly = stream.update({ type: "text_delta", contentIndex: 0, delta: "尾部", partial });
		const event: HostEvent = { type: "stream", sessionId: initial.sessionId, value: stream.project(), appendOnly };
		await Promise.all([client.push(event), reconnect.push(event)]);
		expect(client.snapshot()?.streamingMessage).toEqual(reconnect.snapshot()?.streamingMessage);
		stream.end();
		await client.push({ type: "snapshot", value: { ...initial, streamingMessage: stream.project() } });
		expect(client.snapshot()?.streamingMessage).toBeNull();
	} finally { client.channel.close(); reconnect.channel.close(); }
});

it.each(["snapshot", "stream"] as const)("同批 %s 校准和后续追加不会被误判为相对旧基线的纯追加", async (type) => {
	const client = peer();
	const initial = { ...sessionSnapshot(), streamingMessage: assistant([{ type: "text", text: "旧正文" }], "pending") };
	try {
		await client.push({ type: "snapshot", value: initial });
		const calibrated = assistant([{ type: "text", text: "新" }], "pending");
		client.channel.accept(type === "snapshot" ? { type, value: { ...initial, streamingMessage: calibrated } }
			: { type, sessionId: initial.sessionId, value: calibrated, appendOnly: false });
		await client.push({ type: "stream", sessionId: initial.sessionId, value: assistant([{ type: "text", text: "新正文" }], "pending"), appendOnly: true });
		expect(client.snapshot()?.streamingMessage).toEqual(assistant([{ type: "text", text: "新正文" }], "pending"));
	} finally { client.channel.close(); }
});
