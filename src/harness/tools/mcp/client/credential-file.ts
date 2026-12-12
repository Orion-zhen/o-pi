import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { lockSync } from "proper-lockfile";

export function lockMcpFile(path: string): () => void {
	for (let attempt = 1; ; attempt++) {
		try { return lockSync(path, {}); }
		catch (error) {
			const code = error instanceof Error && "code" in error ? error.code : undefined;
			if (attempt === 10 || (code !== "ELOCKED" && !(process.platform === "win32" && code === "EPERM"))) throw error;
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
		}
	}
}

export function withCredentialFile<T>(path: string, fn: (current: string) => { result: T; next?: string }): T {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	if (!existsSync(path)) writeFileSync(path, "", { flag: "a", mode: 0o600 });
	const release = lockMcpFile(path);
	try {
		const { result, next } = fn(readFileSync(path, "utf8"));
		if (next !== undefined) writeFileSync(path, next, { mode: 0o600 });
		return result;
	} finally { release(); }
}
