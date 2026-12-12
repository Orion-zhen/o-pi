import { chmod, mkdir, readFile, readlink, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "jsonc-parser";
import { expect, it } from "vitest";
import { readProjectToolDefaults, saveProjectToolDefaults } from "../../../../src/harness/tools/defaults/project.ts";
import { useTempDir } from "../../../helpers/lifecycle.ts";

const root = useTempDir("opi-project-tools-");
const signal = new AbortController().signal;

it("读取未配置的项目不创建文件，显式保存空列表后读回空列表", async () => {
	const file = path.join(root.path, ".pi/configs/tools.jsonc");
	await expect(readProjectToolDefaults(root.path)).resolves.toBeUndefined();
	await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
	await saveProjectToolDefaults(root.path, [], signal);
	await expect(readProjectToolDefaults(root.path)).resolves.toEqual([]);
});

it("更新项目默认工具时保留 BOM、注释、其他字段和搜索开关", async () => {
	const file = path.join(root.path, ".pi/configs/tools.jsonc");
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, '\uFEFF{\n  // 项目设置\n  "extensions": [],\n  "default_tools": ["read", "-tool_search"],\n}\n');
	await saveProjectToolDefaults(root.path, ["write"], signal);
	const saved = await readFile(file, "utf8");
	expect(saved.startsWith("\uFEFF")).toBe(true);
	expect(saved).toContain("// 项目设置");
	expect(parse(saved.slice(1))).toEqual({ extensions: [], default_tools: ["write", "-tool_search"] });
});

it("保存默认工具时不覆盖未写完整的项目设置", async () => {
	const file = path.join(root.path, ".pi/configs/tools.jsonc");
	await mkdir(path.dirname(file), { recursive: true });
	const content = '{"default_tools":';
	await writeFile(file, content);
	await expect(saveProjectToolDefaults(root.path, ["read"], signal)).rejects.toThrow("tools.jsonc");
	expect(await readFile(file, "utf8")).toBe(content);
});

it.skipIf(process.platform === "win32")("拒绝读写失效的设置链接，保留链接", async () => {
	const file = path.join(root.path, ".pi/configs/tools.jsonc");
	const target = path.join(root.path, "shared.json");
	await mkdir(path.dirname(file), { recursive: true });
	await symlink(target, file);
	await expect(readProjectToolDefaults(root.path)).rejects.toMatchObject({ code: "ENOENT" });
	await expect(saveProjectToolDefaults(root.path, ["read"], signal)).rejects.toMatchObject({ code: "ENOENT" });
	expect(await readlink(file)).toBe(target);
});

it.skipIf(process.platform === "win32")("通过 tools.jsonc 链接读写共享配置，保存后保留链接和权限", async () => {
	const file = path.join(root.path, "shared.json");
	const link = path.join(root.path, ".pi/configs/tools.jsonc");
	await mkdir(path.dirname(link), { recursive: true });
	await writeFile(file, '{"default_tools":["write"]}');
	await chmod(file, 0o660);
	await symlink(file, link);

	expect(await readProjectToolDefaults(root.path)).toEqual(["write"]);
	await saveProjectToolDefaults(root.path, ["read"], signal);
	expect(JSON.parse(await readFile(file, "utf8")).default_tools).toEqual(["read"]);
	expect(await readlink(link)).toBe(file);
	expect((await stat(file)).mode & 0o777).toBe(0o660);
});
