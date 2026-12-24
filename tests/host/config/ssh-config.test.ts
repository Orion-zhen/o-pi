import { mkdir, readFile, rename, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import { bindRequests } from "../../../src/protocol/connection.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

vi.mock("node:os", async (importOriginal) => {
	const os = await importOriginal<typeof import("node:os")>();
	return { ...os, userInfo: () => ({ ...os.userInfo(), homedir: home.path }) };
});

const home = useTempDir("opi-ssh-config-");
let client: ReturnType<AppHost["createClient"]>;
let file: string;
beforeEach(() => {
	file = path.join(home.path, ".ssh", "config");
	client = new AppHost().createClient();
});
afterEach(async () => { await client.host.dispose(); });

const valid = "Host dev\n    Port 2222\n";
const load = () => bindRequests(client).global.query({ query: "sshConfig" });
const save = (original: string | null, content: string) => bindRequests(client).global.dispatch({ action: "saveSshConfig", original, content });

it("首次保存创建 SSH 配置，OpenSSH 拒绝无效编辑时保留原文件", async () => {
	const original = await load();
	expect(original).toBeNull();
	await save(original, valid);
	if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);

	const loaded = await load();
	expect(loaded).toBe(valid);
	await expect(save(loaded, valid.replace("2222", "not-a-port"))).rejects.toThrow(/Bad port/);
	expect(await readFile(file, "utf8")).toBe(valid);
});

it("保存时拒绝覆盖用户在外部编辑的 SSH 配置", async () => {
	await mkdir(path.dirname(file));
	await writeFile(file, valid);
	const original = await load();
	const external = `# 外部修改\n${original}`;
	await writeFile(file, external);

	await expect(save(original, "Host dev\n    Port 3333\n")).rejects.toThrow("已被修改");
	expect(await readFile(file, "utf8")).toBe(external);
});

it("SSH 配置缺失与空文件是不同版本", async () => {
	const missing = await load();
	await mkdir(path.dirname(file));
	await writeFile(file, "");
	await expect(save(missing, valid)).rejects.toThrow("已被修改");
	const empty = await load();
	expect(empty).toBe("");
	await rename(file, path.join(home.path, "moved"));
	await expect(save(empty, valid)).rejects.toThrow("已被修改");
	expect(await load()).toBeNull();
});

it.skipIf(process.platform === "win32")("不通过 SSH 配置的符号链接读取或修改其他文件", async () => {
	await mkdir(path.dirname(file));
	const target = path.join(home.path, "ssh-config");
	await writeFile(file, valid);
	const original = await load();
	await rename(file, target);
	await symlink(target, file);

	await expect(load()).rejects.toThrow("不是普通文件");
	await expect(save(original, "Host dev\n    Port 3333\n")).rejects.toThrow("不是普通文件");
	expect(await readFile(target, "utf8")).toBe(original);
});
