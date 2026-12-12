import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import { beforeEach, onTestFinished } from "vitest";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";

export function usePetEndpoint(): void {
	const temp = useTempDir("o-pi-o-pet-");
	preserveEnv("O_PET_ENDPOINT");
	beforeEach(() => {
		process.env.O_PET_ENDPOINT = process.platform === "win32"
			? `\\\\.\\pipe\\o-pi-o-pet-${randomUUID()}` : path.join(temp.path, "pet.sock");
	});
}

export async function listenForPet() {
	const messages: unknown[] = [];
	const peers = new Set<Socket>();
	const server = createServer(socket => {
		peers.add(socket);
		socket.once("close", () => peers.delete(socket));
		createInterface({ input: socket }).on("line", line => messages.push(JSON.parse(line)));
	});
	server.listen(process.env.O_PET_ENDPOINT);
	await once(server, "listening");
	async function stop() {
		if (!server.listening) return;
		for (const socket of peers) socket.end();
		await server[Symbol.asyncDispose]();
	}
	onTestFinished(stop);
	return { messages, stop };
}
