import type { GuiClient } from "../../../src/gui/host/client.ts";
import type { GuiHostEvent } from "../../../src/gui/shared/protocol/events.ts";
import { locateTranscript } from "../../../src/gui/frontend/features/chat/transcript/transcript-location.ts";

export function replayEvents(client: GuiClient) {
	const events: GuiHostEvent[] = [];
	client.replay((event) => events.push(event));
	return events;
}

export function readDialogs(client: GuiClient) {
	return replayEvents(client).findLast(event => event.type === "dialogs")?.value ?? [];
}

export function readSnapshot(client: GuiClient) {
	const snapshot = replayEvents(client).findLast((event) => event.type === "snapshot")?.value;
	if (!snapshot) throw new Error("会话尚未就绪");
	return { ...snapshot, messages: locateTranscript(snapshot, undefined).messages };
}
