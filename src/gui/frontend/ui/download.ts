import type { ClientEvent } from "../../../protocol/events.ts";

export function download(event: Extract<ClientEvent, { type: "download" }>): void {
	const url = URL.createObjectURL(new Blob([event.content], { type: event.mimeType }));
	const link = document.createElement("a");
	link.href = url; link.download = event.name; link.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
