import { chmod, mkdir, readFile, readlink, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "jsonc-parser";
import { expect, it } from "vitest";
import { readProjectToolDefaults, saveProjectToolDefaults } from "../../../src/harness/tool-defaults/project.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

const root = useTempDir("opi-project-tools-");
const signal = new AbortController().signal;

it("读取未配置的项目不创建文件，显式保存空列表后读回空列表", async () => {
	const file = path.join(root.path, ".pi", "settings.json");
	await expect(readProjectToolDefaults(root.path)).resolves.toBeUndefined();
	await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
	await saveProjectToolDefaults(root.path, [], signal);
	await expect(readProjectToolDefaults(root.path)).resolves.toEqual([]);
});

it("只替换项目默认工具，保留其他字段、注释和搜索开关", async () => {
	const dir = path.join(root.path, ".pi");
	const file = path.join(dir, "settings.json");
	await mkdir(dir);
	await writeFile(file, '\uFEFF{\n  // 项目设置\n  "theme": "light",\n  "defaultTools": ["read", "-tool_search"],\n}\n');
	await saveProjectToolDefaults(root.path, [], signal);
	const saved = await readFile(file, "utf8");
	expect(saved).toContain("// 项目设置");
	expect(parse(saved.slice(1))).toEqual({ theme: "light", defaultTools: ["tool_search", "-tool_search"] });
	expect(await readProjectToolDefaults(root.path)).toEqual(["tool_search", "-tool_search"]);
});

it("拒绝覆盖损坏的项目设置", async () => {
	const dir = path.join(root.path, ".pi");
	const file = path.join(dir, "settings.json");
	await mkdir(dir);
	await writeFile(file, "{ broken");
	await expect(saveProjectToolDefaults(root.path, ["read"], signal)).rejects.toThrow("settings.json");
	expect(await readFile(file, "utf8")).toBe("{ broken");
});

it.skipIf(process.platform === "win32")("拒绝读写失效的设置链接，保留链接", async () => {
	const file = path.join(root.path, ".pi/settings.json");
	const target = path.join(root.path, "shared.json");
	await mkdir(path.dirname(file));
	await symlink(target, file);
	await expect(readProjectToolDefaults(root.path)).rejects.toMatchObject({ code: "ENOENT" });
	await expect(saveProjectToolDefaults(root.path, ["read"], signal)).rejects.toMatchObject({ code: "ENOENT" });
	expect(await readlink(file)).toBe(target);
});

it.skipIf(process.platform === "win32").each([".pi", ".pi/settings.json"])("通过 %s 链接读写共享配置，保存后保留链接", async relative => {
	const project = path.join(root.path, "project");
	const shared = path.join(root.path, "shared");
	const file = path.join(shared, ".pi/settings.json");
	const link = path.join(project, relative);
	const target = path.join(shared, relative);
	await mkdir(path.dirname(file), { recursive: true });
	await mkdir(path.dirname(link), { recursive: true });
	await writeFile(file, '{"defaultTools":["write"]}');
	await chmod(file, 0o660);
	await symlink(target, link);

	expect(await readProjectToolDefaults(project)).toEqual(["write"]);
	await saveProjectToolDefaults(project, ["read"], signal);
	expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ defaultTools: ["read"] });
	expect(await readlink(link)).toBe(target);
	expect((await stat(file)).mode & 0o777).toBe(0o660);
});
