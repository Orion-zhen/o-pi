import { mkdir, readFile, rename, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GuiHost } from "../../../../src/gui/host/host.ts";
import { useTempDir } from "../../../helpers/lifecycle.ts";

vi.mock("node:os", async (importOriginal) => {
	const os = await importOriginal<typeof import("node:os")>();
	return { ...os, userInfo: () => ({ ...os.userInfo(), homedir: home.path }) };
});

const home = useTempDir("opi-ssh-config-");
let client: ReturnType<GuiHost["createClient"]>;
let file: string;
beforeEach(() => {
	file = path.join(home.path, ".ssh", "config");
	client = new GuiHost().createClient();
});
afterEach(async () => { await client.host.dispose(); });

const load = () => client.query({ query: "sshConfig" }, null);
const save = (original: string, content: string) => client.dispatch({ action: "saveSshConfig", original, content }, null);

it("首次保存创建 SSH 配置，OpenSSH 拒绝无效编辑时保留原文件", async () => {
	const original = await load();
	expect(original).toBe("");
	const valid = "Host dev\n    Port 2222\n";
	await save(original, valid);
	if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);

	const loaded = await load();
	expect(loaded).toBe(valid);
	await expect(save(loaded, loaded.replace("2222", "not-a-port"))).rejects.toThrow(/Bad port/);
	expect(await readFile(file, "utf8")).toBe(valid);
});

it("保存时拒绝覆盖用户在外部编辑的 SSH 配置", async () => {
	await mkdir(path.dirname(file));
	await writeFile(file, "Host dev\n    Port 2222\n");
	const original = await load();
	const external = `# 外部修改\n${original}`;
	await writeFile(file, external);

	await expect(save(original, original.replace("2222", "3333"))).rejects.toThrow("已被修改");
	expect(await readFile(file, "utf8")).toBe(external);
});

it.skipIf(process.platform === "win32")("不通过 SSH 配置的符号链接读取或修改其他文件", async () => {
	await mkdir(path.dirname(file));
	const target = path.join(home.path, "ssh-config");
	await writeFile(file, "Host dev\n    Port 2222\n");
	const original = await load();
	await rename(file, target);
	await symlink(target, file);

	await expect(load()).rejects.toThrow("不是普通文件");
	await expect(save(original, original.replace("2222", "3333"))).rejects.toThrow("不是普通文件");
	expect(await readFile(target, "utf8")).toBe(original);
});
