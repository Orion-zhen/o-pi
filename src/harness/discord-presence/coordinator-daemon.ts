import { createHash } from "node:crypto";
import { open, readFile, unlink, type FileHandle } from "node:fs/promises";
import { createConnection } from "node:net";
import os from "node:os";
import path from "node:path";
import { createPresenceCoordinatorServer } from "./coordinator-server.ts";
import { prepareCoordinatorEndpoint } from "./endpoint.ts";

const STARTUP_IDLE_TIMEOUT_MS = 5_000;

export async function runCoordinator(endpoint: string): Promise<void> {
	await prepareCoordinatorEndpoint(endpoint);
	const lockPath = coordinatorLockPath(endpoint);
	const lock = await acquireLock(lockPath, endpoint);
	if (!lock) return;

	const { promise: stopped, resolve: stop } = Promise.withResolvers<void>();
	const server = createPresenceCoordinatorServer({ endpoint, onEmpty: stop });
	process.once("SIGTERM", stop);
	process.once("SIGINT", stop);
	try {
		if (process.platform !== "win32") await unlinkIfExists(endpoint);
		await server.listen();
		const timer = setTimeout(() => {
			if (server.participantCount() === 0) stop();
		}, STARTUP_IDLE_TIMEOUT_MS).unref();
		await stopped;
		clearTimeout(timer);
	} finally {
		await server.close().catch(() => undefined);
		await lock.close().catch(() => undefined);
		await unlink(lockPath).catch(() => undefined);
		process.off("SIGTERM", stop);
		process.off("SIGINT", stop);
	}
}

function coordinatorLockPath(socketPath: string): string {
	if (process.platform !== "win32") return `${socketPath}.lock`;
	const digest = createHash("sha256").update(socketPath).digest("hex").slice(0, 16);
	return path.join(os.tmpdir(), `o-pi-discord-presence-${digest}.lock`);
}

async function acquireLock(lockPath: string, socketPath: string): Promise<FileHandle | undefined> {
	for (let attempt = 0; attempt < 2; attempt += 1) {
		try {
			const handle = await open(lockPath, "wx", 0o600);
			await handle.writeFile(String(process.pid));
			return handle;
		} catch (error) {
			if (!hasCode(error, "EEXIST")) throw error;
			if (await socketAcceptsConnections(socketPath)) return undefined;
			const owner = await lockOwner(lockPath);
			if (owner !== undefined && processIsAlive(owner)) return undefined;
			await unlinkIfExists(lockPath);
			if (process.platform !== "win32") await unlinkIfExists(socketPath);
		}
	}
	return undefined;
}

async function lockOwner(lockPath: string): Promise<number | undefined> {
	let raw: string;
	try {
		raw = await readFile(lockPath, "utf8");
	} catch (error) {
		if (hasCode(error, "ENOENT")) return undefined;
		throw error;
	}
	const pid = Number(raw);
	return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

function processIsAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		if (hasCode(error, "EPERM")) return true;
		if (hasCode(error, "ESRCH")) return false;
		throw error;
	}
}

function socketAcceptsConnections(socketPath: string): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = createConnection(socketPath);
		const finish = (connected: boolean): void => {
			socket.destroy();
			resolve(connected);
		};
		socket.once("connect", () => finish(true));
		socket.once("error", () => finish(false));
	});
}

async function unlinkIfExists(file: string): Promise<void> {
	try {
		await unlink(file);
	} catch (error) {
		if (!hasCode(error, "ENOENT")) throw error;
	}
}

function hasCode(error: unknown, code: string): boolean {
	return error !== null && typeof error === "object" && "code" in error && error.code === code;
}
