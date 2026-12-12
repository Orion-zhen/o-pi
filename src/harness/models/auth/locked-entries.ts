import type { AuthOperationOptions } from "@earendil-works/pi-ai";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { lock, lockSync } from "proper-lockfile";
import { isRecord } from "../../platform/record.ts";

function contention(error: unknown) {
	const code = error instanceof Error && "code" in error ? error.code : undefined;
	return code === "ELOCKED" || (process.platform === "win32" && code === "EPERM") ? code : undefined;
}

export class LockedEntries<V> {
	private revision: string | undefined;
	private snapshot: Record<string, V> = {};
	private writes = new Set<Promise<unknown>>();
	constructor(private path: string) {}

	private fileRevision() {
		const st = statSync(this.path, { bigint: true, throwIfNoEntry: false });
		return st && `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
	}

	private ensureFile() {
		mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
		try { writeFileSync(this.path, "{}", { flag: "wx", mode: 0o600 }); }
		catch (error) { if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error; }
	}

	private load(): Record<string, V> {
		const content = readFileSync(this.path, "utf8").replace(/^\uFEFF/, "");
		const entries: unknown = content ? JSON.parse(content) : {};
		if (!isRecord(entries)) throw new Error(`Expected an object in ${basename(this.path)}.`);
		return entries as Record<string, V>;
	}

	private async locked<T>(signal: AbortSignal | undefined, run: (check: () => void) => Promise<T>) {
		signal?.throwIfAborted();
		if (!this.fileRevision()) this.ensureFile();
		let compromised: Error | undefined;
		const check = () => { signal?.throwIfAborted(); if (compromised) throw compromised; };
		const deadline = Date.now() + 30_000;
		let release: () => Promise<void>;
		for (let retry = 0, eperm = 0; ; retry++) {
			try {
				release = await lock(this.path, { stale: 30_000, retries: 0, onCompromised(error) { compromised = error; } });
				break;
			} catch (error) {
				check();
				const code = contention(error), remaining = deadline - Date.now();
				if (!code || remaining <= 0 || (code === "EPERM" && ++eperm > 5)) throw error;
				await sleep(Math.min(remaining, Math.min(10 * 2 ** retry, 1000) * (1 + Math.random())), undefined, { signal });
			}
		}
		try { check(); return await run(check); }
		finally { if (!compromised) await release(); }
	}

	async latest(signal?: AbortSignal) {
		signal?.throwIfAborted();
		const revision = this.fileRevision();
		if (revision && revision === this.revision) return this.snapshot;
		const read = () => {
			this.snapshot = this.load();
			this.revision = this.fileRevision();
			return this.snapshot;
		};
		if (!revision) this.ensureFile();
		// 模型目录会同时查询多个服务。首个读者更新快照后，其余读者只检查文件版本。
		let release: () => void;
		try { release = lockSync(this.path, { stale: 30_000 }); }
		catch (error) {
			if (!contention(error)) throw error;
			return this.locked(signal, async () => read());
		}
		try { return read(); } finally { release(); }
	}

	private save(data: Record<string, V>) {
		writeFileSync(this.path, JSON.stringify(data, null, 2), { mode: 0o600 });
		this.snapshot = data;
		this.revision = this.fileRevision();
	}

	async modify(provider: string, fn: (current: V | undefined) => Promise<V | undefined>, options?: AuthOperationOptions) {
		const write = this.locked(options?.signal, async check => {
			const data = this.load();
			const next = await fn(data[provider]);
			check();
			if (next === undefined) return data[provider];
			this.save({ ...data, [provider]: next });
			return next;
		});
		this.writes.add(write);
		try { return await write; } finally { this.writes.delete(write); }
	}

	async delete(provider: string, options?: AuthOperationOptions) {
		const write = this.locked(options?.signal, async () => {
			const data = this.load();
			delete data[provider];
			this.save(data);
		});
		this.writes.add(write);
		try { await write; } finally { this.writes.delete(write); }
	}

	async settle() { await Promise.allSettled(this.writes); }
}
