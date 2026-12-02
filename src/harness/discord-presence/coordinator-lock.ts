import { mkdtemp, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";

function hasCode(error: unknown, ...codes: string[]): boolean {
	return error instanceof Error && "code" in error && typeof error.code === "string" && codes.includes(error.code);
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

async function release(directory: string, owner: string | undefined): Promise<void> {
	if (owner !== undefined) await rm(path.join(directory, owner), { force: true });
	// 另一进程可能已经移除空目录或发布新锁。rmdir 不会删除含新 PID 的目录。
	try { await rmdir(directory); }
	catch (error) { if (!hasCode(error, "ENOENT", "ENOTEMPTY", "EEXIST")) throw error; }
}

async function readOwners(directory: string): Promise<string[] | undefined> {
	try { return await readdir(directory); }
	catch (error) { if (hasCode(error, "ENOENT")) return undefined; throw error; }
}

export async function acquireCoordinatorLock(directory: string): Promise<AsyncDisposable | undefined> {
	const owners = await readOwners(directory);
	if (owners) {
		const [owner] = owners;
		if (owner !== undefined) {
			if (owners.length !== 1 || !/^[1-9]\d*$/.test(owner)) throw new Error(`Invalid coordinator lock: ${directory}`);
			if (processIsAlive(Number(owner))) return;
		}
		await release(directory, owner);
	}

	// 原子发布非空目录。竞争者不会看到还未写入 PID 的新锁。
	const pid = String(process.pid);
	const staging = await mkdtemp(`${directory}-${pid}-`);
	await using _staging = { [Symbol.asyncDispose]: () => rm(staging, { recursive: true, force: true }) };
	await writeFile(path.join(staging, pid), "");
	try { await rename(staging, directory); }
	catch (error) {
		if (hasCode(error, "EEXIST", "ENOTEMPTY")) return;
		throw error;
	}
	return { [Symbol.asyncDispose]: () => release(directory, pid) };
}
