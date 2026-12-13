import type { AppClient } from "../../src/host/client.ts";
import type { HostEvent } from "../../src/protocol/events.ts";
import { locateTranscript } from "../../src/client/chat/locate.ts";

export function replayEvents(client: AppClient) {
	const events: HostEvent[] = [];
	client.replay((event) => events.push(event));
	return events;
}

export function readDialogs(client: AppClient) {
	return replayEvents(client).findLast(event => event.type === "dialogs")?.value ?? [];
}

export function readSnapshot(client: AppClient) {
	const snapshot = replayEvents(client).findLast((event) => event.type === "snapshot")?.value;
	if (!snapshot) throw new Error("会话尚未就绪");
	return { ...snapshot, messages: locateTranscript(snapshot, undefined).messages };
}
