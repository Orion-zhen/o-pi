import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { getOrCreateDeviceId } from "../../../../src/harness/models/auth/device-id.ts";
import { FileCredentials } from "../../../../src/harness/models/auth/credentials.ts";
import { useModelServicesTestSetup } from "../test-support.ts";
import { fixtureModels, loadProvider } from "../fixtures.ts";

const temp = useModelServicesTestSetup();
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

it("会话关闭时取消凭据请求，已发起的 Radius 令牌轮换仍写回磁盘", async () => {
	const store = new FileCredentials(join(temp.path, "auth.json"));
	await store.modify("radius", async () => token("expired"));
	const runtime = await fixtureModels(temp.path);
	const started = Promise.withResolvers<void>(), response = Promise.withResolvers<Response>();
	vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
		started.resolve();
		return response.promise;
	});
	const auth = runtime.getAuth("radius");
	await started.promise;
	let closed = false;
	const closing = runtime.dispose().then(() => { closed = true; });
	try {
		await expect(auth).rejects.toMatchObject({ name: "AbortError" });
		expect(closed).toBe(false);
	} finally {
		response.resolve(Response.json({ access_token: "new", refresh_token: "rotated", expires_in: 3600 }));
		await closing;
	}
	expect(await store.read("radius")).toMatchObject({ access: "new", refresh: "rotated" });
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

it.runIf(process.platform === "win32")("未安装 Bash 时用系统 Shell 解析命令密钥", async () => {
	vi.stubEnv("ProgramFiles", temp.path);
	vi.stubEnv("ProgramFiles(x86)", temp.path);
	vi.stubEnv("PATH", temp.path);
	vi.stubEnv("OPI_TEST_KEY", "fixture-key");
	const store = new FileCredentials(join(temp.path, "auth.json"));
	await store.modify("fixture", async () => ({ type: "api_key", key: "!echo %OPI_TEST_KEY%" }));
	expect(await store.read("fixture")).toEqual({ type: "api_key", key: "fixture-key" });
});

it("命令密钥执行失败后不切换解释器重跑", async () => {
	const store = new FileCredentials(join(temp.path, "auth.json"));
	const marker = join(temp.path, "attempts");
	const key = `!node -e "require('node:fs').appendFileSync(process.argv[1], 'x'); process.exit(1)" "${marker}"`;
	await store.modify("fixture", async () => ({ type: "api_key", key }));
	expect(await store.read("fixture")).toEqual({ type: "api_key" });
	expect(await readFile(marker, "utf8")).toBe("x");
});

it("凭据文件损坏后拒绝旧快照，修复后按最新内容读取", async () => {
	const path = join(temp.path, "auth.json");
	const store = new FileCredentials(path);
	await store.modify("fixture", async () => token("previous"));
	await writeFile(path, '{"fixture":');
	await expect(store.read("fixture")).rejects.toThrow(SyntaxError);
	await expect(store.list({ signal: new AbortController().signal })).rejects.toThrow(SyntaxError);
	for (const content of ["[]", "null", '"private-secret"']) {
		await writeFile(path, content);
		await expect(store.read("fixture")).rejects.toThrow(/auth\.json/);
		await expect(store.modify("fixture", async () => token("updated"))).rejects.toThrow(/auth\.json/);
		expect(await readFile(path, "utf8")).toBe(content);
	}
	await writeFile(path, "{}");
	expect(await store.read("fixture")).toBeUndefined();
});

it("检查内置服务是否已配置时不运行密钥命令，请求凭据时才执行", async () => {
	const marker = join(temp.path, "command.txt");
	const apiKey = `!node -e "require('node:fs').writeFileSync(process.argv[1], 'called'); process.stdout.write('fixture')" "${marker}"`;
	const { runtime } = await loadProvider(temp.path, { apiKey }, "openai");
	expect(await runtime.checkAuth("openai")).toMatchObject({ type: "api_key" });
	await expect(stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
	expect((await runtime.getAuth("openai"))?.auth.apiKey).toBe("fixture");
	expect(await readFile(marker, "utf8")).toBe("called");
});

it("设备标识跨会话保留，不创建用户偏好或 Pi 设置", async () => {
	const agent = temp.path;
	const id = getOrCreateDeviceId();
	expect(getOrCreateDeviceId()).toBe(id);
	expect(await readFile(join(agent, "state/device-id"), "utf8")).toBe(id);
	await expect(readFile(join(agent, "settings.json"))).rejects.toMatchObject({ code: "ENOENT" });
	await expect(readFile(join(agent, "configs/session.jsonc"))).rejects.toMatchObject({ code: "ENOENT" });
});
