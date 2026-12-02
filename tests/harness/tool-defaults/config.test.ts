import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { beforeEach, expect, it } from "vitest";
import { saveUserToolDefaults } from "../../../src/harness/tool-defaults/config.ts";
import { preserveEnv, useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-tool-defaults-");
preserveEnv("PI_CODING_AGENT_DIR");
let agentDir: string;
let settingsPath: string;

beforeEach(() => {
	agentDir = path.join(temp.path, "agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	settingsPath = path.join(agentDir, "settings.json");
});

it("首次保存选择后，SDK 从全局设置读取默认工具", async () => {
	await expect(saveUserToolDefaults(["read", "codemode"])).resolves.toBe(settingsPath);
	expect(SettingsManager.create(temp.path, agentDir).getDefaultTools()).toEqual(["read", "codemode"]);
});

it("清空选择后 SDK 不继承默认工具，保存其他设置也不丢失搜索排除项", async () => {
	await mkdir(agentDir);
	await writeFile(settingsPath, '\uFEFF{"theme":"dark","defaultTools":["+codemode","-tool_search"]}');
	const sdk = SettingsManager.create(temp.path, agentDir);
	await saveUserToolDefaults([]);
	expect(JSON.parse(await readFile(settingsPath, "utf8")).theme).toBe("dark");
	sdk.setTheme("light");
	await sdk.flush();
	const saved = JSON.parse(await readFile(settingsPath, "utf8"));
	expect(saved.theme).toBe("light");
	expect(saved.defaultTools).toContain("-tool_search");
	expect(SettingsManager.create(temp.path, agentDir).getDefaultTools()).toEqual([]);
});

it("保存默认工具时不覆盖语法错误的全局设置", async () => {
	await mkdir(agentDir);
	const content = '{"theme":"dark",}';
	await writeFile(settingsPath, content);
	await expect(saveUserToolDefaults(["read"])).rejects.toThrow();
	expect(await readFile(settingsPath, "utf8")).toBe(content);
});
