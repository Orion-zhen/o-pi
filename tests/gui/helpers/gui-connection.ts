import { connectGuiClient } from "../../../src/gui/backend/channel.ts";
import type { GuiDelivery } from "../../../src/gui/shared/protocol/sync.ts";
import type { HostEvent } from "../../../src/protocol/events.ts";

function unexpected(): never { throw new Error("事件回放不处理宿主请求"); }

export function connectReplay(send: (delivery: GuiDelivery) => void, serverId?: string) {
	let accept: (event: HostEvent) => void;
	const connection = connectGuiClient({
		id: "fixture", closed: false,
		workspacePaths: unexpected, readImageResource: unexpected, dispatch: unexpected, query: unexpected,
		connect(receive, onClose) {
			accept = receive;
			return { attend() {}, close() { onClose?.(); } };
		},
	}, send, serverId);
	return { accept: (event: HostEvent) => accept(event), acknowledge: connection.acknowledge, close: connection.close };
}
