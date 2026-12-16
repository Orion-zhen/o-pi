import { Socket } from "node:net";
import { expect, it } from "vitest";
import { readCoordinatorMessages } from "../../../../../src/harness/integrations/discord-presence/coordinator/protocol.ts";
import { coordinatedConfig } from "../fixtures.ts";

it("注册消息的中文跨分片时，仍按顺序收到注册和随后的活动更新", () => {
	const register = { type: "register", participantId: "pi", startedAt: 100, config: coordinatedConfig(),
		presence: { activity: { details: "等待输入", instance: false }, activeAt: 101 } };
	const update = { type: "activity", presence: { activity: { details: "读取 main.ts", instance: false }, activeAt: 102 } };
	const bytes = Buffer.from(`${JSON.stringify(register)}\n${JSON.stringify(update)}\n`);
	const split = bytes.indexOf("等") + 1;
	const socket = new Socket();
	const messages: unknown[] = [];
	try {
		readCoordinatorMessages(socket, message => messages.push(message));
		socket.emit("data", bytes.subarray(0, split));
		expect(messages).toEqual([]);
		socket.emit("data", bytes.subarray(split));
		expect(messages).toEqual([register, update]);
	} finally { socket.destroy(); }
});
