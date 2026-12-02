import { once } from "node:events";
import { chmod } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import {
	isClientMessage, readCoordinatorMessages, writeCoordinatorMessage,
	type CoordinatedActivity, type CoordinatedPresenceConfig,
} from "./coordinator-protocol.ts";
import { DiscordCoordinatorOutput } from "./output.ts";

interface Participant {
	id: string;
	socket: Socket;
	config: CoordinatedPresenceConfig;
	presence: CoordinatedActivity | undefined;
	order: number;
}

export function createPresenceCoordinatorServer({ endpoint, onEmpty }: { endpoint: string; onEmpty: () => void }) {
	const participants = new Map<string, Participant>();
	const sockets = new Set<Socket>();
	const output = new DiscordCoordinatorOutput(broadcastStatus);
	const server = createServer(accept);
	let closing = false;
	let order = 0;
	// 保留已退出成员的起点，直到最后一个成员退出。
	let groupStartedAt = Infinity;

	function broadcastStatus(): void {
		for (const { socket } of participants.values()) {
			writeCoordinatorMessage(socket, { type: "status", status: output.getStatus(), groupStartedAt });
		}
	}

	function refreshOutput(): void {
		let latest: { config: CoordinatedPresenceConfig; presence: CoordinatedActivity; order: number } | undefined;
		for (const { config, presence, order } of participants.values()) {
			if (!presence) continue;
			if (!latest || presence.activeAt > latest.presence.activeAt
				|| (presence.activeAt === latest.presence.activeAt && order > latest.order)) {
				latest = { config, presence, order };
			}
		}
		if (!latest) {
			void output.hide();
			return;
		}
		const { activity } = latest.presence;
		output.show({
			config: latest.config,
			activity: activity.startTimestamp === undefined ? activity : { ...activity, startTimestamp: groupStartedAt },
		});
	}

	function accept(socket: Socket): void {
		sockets.add(socket);
		socket.unref();
		let participant: Participant | undefined;
		readCoordinatorMessages(socket, message => {
			if (!isClientMessage(message)) return socket.destroy();
			if (message.type === "register") {
				if (participant) return socket.destroy();
				const previous = participants.get(message.participantId);
				previous?.socket.destroy();
				participant = {
					id: message.participantId, socket, config: message.config,
					presence: message.presence, order: previous?.order ?? ++order,
				};
				participants.set(participant.id, participant);
				groupStartedAt = Math.min(groupStartedAt, message.startedAt);
				refreshOutput();
				broadcastStatus();
				return;
			}
			if (!participant) return socket.destroy();
			if (message.type === "configure") participant.config = message.config;
			else {
				participant.presence = message.presence;
				participant.order = ++order;
			}
			refreshOutput();
		});
		socket.on("error", () => {});
		socket.once("close", () => {
			sockets.delete(socket);
			if (!participant || participants.get(participant.id) !== participant) return;
			participants.delete(participant.id);
			if (closing) return;
			if (participants.size === 0) onEmpty();
			else refreshOutput();
		});
	}

	return {
		async listen() {
			await once(server.listen(endpoint), "listening");
			if (process.platform !== "win32") await chmod(endpoint, 0o600).catch(() => undefined);
		},
		async [Symbol.asyncDispose]() {
			closing = true;
			for (const socket of sockets) socket.destroy();
			try {
				if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
			} finally {
				await output.hide();
			}
		},
		participantCount: () => participants.size,
	};
}
