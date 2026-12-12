import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { FileCredentials } from "../../../../src/harness/models/auth/credentials.ts";
import { useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-auth-");
const token = (access: string) => ({ type: "oauth" as const, access, refresh: "fixture", expires: 100 });

it("两个会话轮换凭据时串行读取最新值，等待中的取消不会覆盖已接受的写入", async () => {
	const path = join(temp.path, "auth.json");
	const left = new FileCredentials(path), right = new FileCredentials(path);
	await left.modify("provider", async () => token("first"));
	const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
	const refresh = left.modify("provider", async current => {
		expect(current).toEqual(token("first"));
		started.resolve();
		await release.promise;
		return token("second");
	});
	await started.promise;
	const abort = new AbortController();
	const cancelled = right.delete("provider", { signal: abort.signal });
	let settled = false;
	const closing = left.settle().then(() => { settled = true; });
	const follow = right.modify("provider", async current => {
		expect(current).toEqual(token("second"));
		return token("third");
	});
	try {
		abort.abort();
		await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
		expect(settled).toBe(false);
	} finally { release.resolve(); await Promise.all([refresh, closing, follow]); }
	expect(await left.read("provider")).toEqual(token("third"));
	await left.modify("other", async () => ({ type: "api_key", key: "keep" }));
	await right.delete("provider");
	expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ other: { type: "api_key", key: "keep" } });
	if (process.platform !== "win32") expect((await stat(path)).mode & 0o077).toBe(0);
});

it("保存同一个命令密钥后重新解析，列出凭据时不执行命令", async () => {
	const store = new FileCredentials(join(temp.path, "auth.json"));
	const source = join(temp.path, "key.txt");
	const key = `!node -e "process.stdout.write(require('node:fs').readFileSync(process.argv[1]))" "${source}"`;
	const save = () => store.modify("fixture", async () => ({ type: "api_key", key }));
	await save();
	expect(await store.list()).toEqual([{ providerId: "fixture", type: "api_key" }]);
	await writeFile(source, "first");
	expect(await store.read("fixture")).toEqual({ type: "api_key", key: "first" });
	await writeFile(source, "second");
	expect(await store.read("fixture")).toEqual({ type: "api_key", key: "first" });
	await save();
	expect(await store.read("fixture")).toEqual({ type: "api_key", key: "second" });
});
