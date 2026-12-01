import { mkdir, rm } from "node:fs/promises";
import { chmodSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export async function replaceConfigFile(
	target: string, expected: string, content: string,
	{ readCurrent = file => readFileSync(file, "utf8"), mode, signal }: {
		readCurrent?: (file: string) => string; mode?: number; signal?: AbortSignal;
	} = {},
): Promise<void> {
	signal?.throwIfAborted();
	await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
	signal?.throwIfAborted();
	// 在同一个同步片段中检查版本并原子替换，拒绝覆盖读取后的修改。
	let current: string;
	try {
		current = readCurrent(target);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") current = "";
		else throw error;
	}
	if (current !== expected) throw new Error("设置文件已被修改，请重新打开后编辑。");
	const temporary = `${target}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
		if (mode !== undefined) chmodSync(temporary, mode);
		renameSync(temporary, target);
	} catch (error) {
		await rm(temporary, { force: true });
		throw error;
	}
}
