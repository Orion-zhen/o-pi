import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { chmod, mkdir, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { finished } from "node:stream/promises";
import { retainStoragePath } from "../../../platform/storage/active.ts";
import { shellOutputDirectory } from "../../../platform/storage/paths.ts";

export type CaptureLocation = { sessionId: string; toolCallId: string } | { temporary: true };

type Unavailable = { kind: "unavailable"; error: string };
type CapturedLog = { kind: "complete" | "limited"; path: string } | Unavailable;

function unavailable(error: unknown): Unavailable {
	return { kind: "unavailable", error: error instanceof Error ? error.message : String(error) };
}

export async function createCaptureLog(location: CaptureLocation, maxBytes: number) {
	const log = await openLog(location).catch(unavailable);
	if ("kind" in log) {
		return { append() {}, async finish() { return log; }, async discard() {} };
	}
	let received = 0;
	return {
		append(bytes: Buffer) {
			if (log.stream.destroyed) return;
			const remaining = maxBytes - received;
			if (remaining > 0) log.stream.write(bytes.subarray(0, remaining));
			received += bytes.length;
		},
		async finish(): Promise<CapturedLog> {
			log.stream.end();
			const failure = await log.closed;
			return failure ?? { kind: received > maxBytes ? "limited" : "complete", path: log.path };
		},
		async discard() {
			log.stream.destroy();
			if (await log.closed) return;
			await rm(log.path, { force: true });
		},
	};
}

async function openLog(location: CaptureLocation) {
	let logPath: string;
	const temporary = "temporary" in location;
	if (temporary) {
		logPath = path.resolve(tmpdir(), "opi-output-" + randomUUID().replaceAll("-", ""));
	} else {
		const dir = path.join(shellOutputDirectory(), sanitizePathPart(location.sessionId));
		logPath = path.join(dir, `${sanitizePathPart(location.toolCallId)}.log`);
		await mkdir(dir, { recursive: true, mode: 0o700 });
		await chmodForPlatform(dir, 0o700);
	}
	const file = await open(logPath, temporary ? "wx" : "w", 0o600);
	// 远端进程断开时，尚在写入的日志无法交给调用方。
	const onExit = () => { try { rmSync(logPath, { force: true }); } catch { /* 进程正在退出。 */ } };
	if (temporary) process.once("exit", onExit);
	try {
		if (!temporary) await chmodForPlatform(logPath, 0o600);
		const stream = file.createWriteStream();
		const release = temporary ? () => process.off("exit", onExit) : retainStoragePath(logPath);
		// 写入可能在命令退出前失败，立即监听并保留诊断。
		const closed = finished(stream, { cleanup: true }).catch(async (error: unknown) => {
			await rm(logPath, { force: true }).catch(() => undefined);
			return unavailable(error);
		}).finally(release);
		return { path: logPath, stream, closed };
	} catch (error) {
		if (temporary) process.off("exit", onExit);
		await file.close().catch(() => undefined);
		await rm(logPath, { force: true }).catch(() => undefined);
		throw error;
	}
}

function sanitizePathPart(value: string): string {
	const part = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 96);
	if (!part || part === "." || part === "..") throw new Error("Invalid shell log path component.");
	return part;
}

async function chmodForPlatform(target: string, mode: number): Promise<void> {
	if (process.platform !== "win32") {
		await chmod(target, mode);
		return;
	}
	try {
		await chmod(target, mode);
	} catch {
		// Windows 不提供完整 POSIX mode 语义，创建时的 mode 仍作为权限提示。
	}
}
