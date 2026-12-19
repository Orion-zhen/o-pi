import { onTestFinished } from "vitest";
import { GuiReceiver, type GuiDelivery, type GuiFrame, type GuiFrameEvent } from "../../../src/gui/shared/protocol/sync.ts";
import type { HostEvent } from "../../../src/protocol/events.ts";
import { connectReplay } from "../helpers/gui-connection.ts";

export function syncPeer() {
	const receiver = new GuiReceiver();
	const frames: GuiFrame[] = [];
	const events: GuiFrameEvent[] = [];
	const connection = connectReplay(delivery => {
		const wire = JSON.parse(JSON.stringify(delivery)) as GuiDelivery;
		if (wire.kind !== "frame") throw new Error("不应收到通知");
		frames.push(wire);
		for (const event of wire.events) events.push(receiver.accept(event));
	});
	onTestFinished(connection.close);
	return {
		frames, events,
		sessions: () => events.findLast(event => event.type === "sessions")?.value,
		snapshot: () => events.findLast(event => event.type === "snapshot")?.value,
		async push(...batch: HostEvent[]) { for (const event of batch) connection.accept(event); },
		async acknowledge(id: number) { connection.acknowledge(id); },
	};
}
