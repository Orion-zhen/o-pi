import { mkdir, readFile } from "node:fs/promises";
import { mkdirSync, rmSync, chmodSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { lockSync } from "proper-lockfile";
import { isRecord } from "../../platform/record.ts";
import { isNotFound } from "./loader.ts";

export function withConfigFileLock<T>(file: string, directoryMode: number, action: () => T) {
	mkdirSync(path.dirname(file), { recursive: true, mode: directoryMode });
	for (let attempt = 1; ; attempt++) {
		let release;
		try { release = lockSync(file, { realpath: false }); }
		catch (error) {
			if (attempt >= 10 || !isRecord(error) || error.code !== "ELOCKED") throw error;
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
			continue;
		}
		try { return action(); } finally { release(); }
	}
}

export function readConfigTextSync(path: string) {
	try { return readFileSync(path, "utf8"); }
	catch (error) { if (isNotFound(error)) return null; throw error; }
}

export async function readConfigText(file: string): Promise<string | null> {
	try { return await readFile(file, "utf8"); }
	catch (error) { if (isNotFound(error)) return null; throw error; }
}

export async function replaceConfigFile(
	target: string, expected: string | null, content: string,
	{ readCurrent = file => readFileSync(file, "utf8"), mode, signal }: {
		readCurrent?: (file: string) => string; mode?: number; signal?: AbortSignal;
	} = {},
): Promise<void> {
	signal?.throwIfAborted();
	await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
	signal?.throwIfAborted();
	// 在同一个同步片段中检查版本并原子替换，拒绝覆盖读取后的修改。
	let current: string | null;
	try {
		current = readCurrent(target);
	} catch (error) {
		if (!isNotFound(error)) throw error;
		current = null;
	}
	if (current !== expected) throw new Error("设置文件已被修改，请重新打开后编辑。");
	writeConfigFileSync(target, content, mode);
}

export function writeConfigFileSync(target: string, content: string, mode?: number) {
	const temporary = `${target}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
		if (mode !== undefined) chmodSync(temporary, mode);
		renameSync(temporary, target);
	} catch (error) {
		rmSync(temporary, { force: true });
		throw error;
	}
}
