import { rm } from "node:fs/promises";
import { acquireCoordinatorLock } from "./coordinator-lock.ts";
import { createPresenceCoordinatorServer } from "./coordinator-server.ts";
import { prepareCoordinatorEndpoint } from "./endpoint.ts";

const STARTUP_IDLE_TIMEOUT_MS = 5_000;

export async function runCoordinator(endpoint: string): Promise<void> {
	if (process.platform === "win32") return serve(endpoint);
	await prepareCoordinatorEndpoint(endpoint);
	await using lock = await acquireCoordinatorLock(`${endpoint}.lock.d`);
	if (!lock) return;
	await rm(endpoint, { force: true });
	await serve(endpoint);
}

async function serve(endpoint: string): Promise<void> {
	const { promise: stopped, resolve: stop } = Promise.withResolvers<void>();
	process.once("SIGTERM", stop);
	process.once("SIGINT", stop);
	try {
		await using server = createPresenceCoordinatorServer({ endpoint, onEmpty: stop });
		try { await server.listen(); }
		catch (error) {
			// Windows 命名管道由首个监听者独占，不需要文件锁。
			if (process.platform === "win32" && error instanceof Error && "code" in error && error.code === "EADDRINUSE") return;
			throw error;
		}
		const timer = setTimeout(() => {
			if (server.participantCount() === 0) stop();
		}, STARTUP_IDLE_TIMEOUT_MS).unref();
		await stopped;
		clearTimeout(timer);
	} finally {
		process.off("SIGTERM", stop);
		process.off("SIGINT", stop);
	}
}
