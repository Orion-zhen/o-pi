import type { Socket } from "node:net";
import { compile, int, lit, num, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";

const MAX_MESSAGE_BYTES = 32 * 1024;
const timestamp = num({ exclusiveMinimum: 0 });
const text = opt(str({ minLength: 1, maxLength: 256 }));
const activity = obj({
	details: text, state: text, startTimestamp: opt(timestamp), instance: lit(false),
	largeImageKey: text, largeImageText: text, smallImageKey: text, smallImageText: text,
});
const config = obj({
	applicationId: str({ pattern: "^[0-9]{17,20}$" }),
	updateIntervalMs: int({ minimum: 5_000, maximum: 60_000 }),
	retryIntervalMs: int({ minimum: 5_000, maximum: 300_000 }),
});
const presence = obj({ activity, activeAt: timestamp });
const clientMessage = union([
	obj({ type: lit("register"), participantId: str({ minLength: 1, maxLength: 128 }), startedAt: timestamp, config, presence: opt(presence) }),
	obj({ type: lit("configure"), config }),
	obj({ type: lit("activity"), presence }),
]);
const status = oneOf(["disabled", "disconnected", "connecting", "connected"]);
const serverMessage = obj({ type: lit("status"), status, groupStartedAt: timestamp });

export type DiscordActivityPayload = Static<typeof activity>;
export type PresenceConnectionStatus = Static<typeof status>;
export type CoordinatedPresenceConfig = Static<typeof config>;
export type CoordinatedActivity = Static<typeof presence>;
type ClientMessage = Static<typeof clientMessage>;
type ServerMessage = Static<typeof serverMessage>;
const clientValidator = compile(clientMessage);
const serverValidator = compile(serverMessage);

export function isClientMessage(value: unknown): value is ClientMessage { return clientValidator.check(value); }
export function isServerMessage(value: unknown): value is ServerMessage { return serverValidator.check(value); }

export function writeCoordinatorMessage(socket: Socket, message: ClientMessage | ServerMessage): void {
	if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
}

export function readCoordinatorMessages(
	socket: Socket,
	onMessage: (value: unknown) => void,
): void {
	let buffered = Buffer.alloc(0);
	const onData = (chunk: Buffer): void => {
		buffered = Buffer.concat([buffered, chunk]);
		while (!socket.destroyed) {
			const newline = buffered.indexOf(0x0a);
			if ((newline < 0 ? buffered.length : newline) > MAX_MESSAGE_BYTES) {
				socket.destroy();
				return;
			}
			if (newline < 0) return;
			const line = buffered.subarray(0, newline);
			buffered = buffered.subarray(newline + 1);
			let parsed: unknown;
			try {
				parsed = JSON.parse(line.toString("utf8"));
			} catch {
				socket.destroy();
				return;
			}
			onMessage(parsed);
		}
	};
	socket.on("data", onData);
	socket.once("close", () => socket.off("data", onData));
}
