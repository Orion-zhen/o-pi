import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../src/harness/workspace/config/loader.ts";
import type { ToolPreferences } from "../../../../src/harness/tools/defaults/types.ts";
import { WorkspaceSettings } from "../../../../src/harness/session/settings/workspace.ts";
import { beforeEach, expect, it } from "vitest";
import { initialToolNames, localToolEntries, saveUserToolDefaults, toolPreset } from "../../../../src/harness/tools/defaults/config.ts";
import { writeConfigs } from "../../../helpers/configs.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-tool-defaults-");
preserveEnv("PI_CODING_AGENT_DIR");
const defaults = readDefaultJsoncConfigSync<ToolPreferences>(CONFIG_DEFINITIONS.tools);
const shell = process.platform === "win32" ? defaults.shell.windows : defaults.shell.other;
let agentDir: string;
let settingsPath: string;

beforeEach(() => {
	agentDir = path.join(temp.path, "agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	settingsPath = path.join(agentDir, "configs/tools.jsonc");
});

it("首次保存选择后，会话从全局设置读取默认工具", () => {
	saveUserToolDefaults(["read", "codemode"]);
	expect(localToolEntries(new WorkspaceSettings(temp.path, false).tools)).toEqual(["read", "codemode"]);
});

it("基础预设使用随包列表，本地按用户 Shell 设置展开，远端按目标平台展开", async () => {
	const windows = defaults.shell.windows === "powershell" ? "bash" : "powershell";
	await writeConfigs(agentDir, { tools: { default_tools: ["read"], shell: { windows } } });
	const settings = new WorkspaceSettings(temp.path, false);
	for (const [platform, remote, expected] of [
		["win32", false, windows], ["win32", true, defaults.shell.windows],
		["linux", true, defaults.shell.other], ["darwin", true, defaults.shell.other],
	] as const) {
		expect(toolPreset(settings.tools, platform, remote)).toMatchObject({
			shell: expected, base: defaults.default_tools.map(name => name === "$shell" ? expected : name),
		});
	}
	expect(initialToolNames(settings.tools, process.platform, false).filter(name => name !== "tool_search")).toEqual(["read"]);
});

it("用户列表和项目增减项按工作区平台解析 Shell", async () => {
	await writeConfigs(agentDir, { tools: { default_tools: ["read", "$shell"] } });
	const settings = new WorkspaceSettings(temp.path, true);
	expect(initialToolNames(settings.tools, process.platform, false)).toContain(shell);
	await writeConfigs(path.join(temp.path, ".pi"), { tools: { default_tools: ["-$shell"] } });
	settings.reload();
	expect(initialToolNames(settings.tools, process.platform, false).filter(name => name !== "tool_search")).toEqual(["read"]);
	await writeConfigs(path.join(temp.path, ".pi"), { tools: { default_tools: ["write", "+$shell"] } });
	settings.reload();
	expect(initialToolNames(settings.tools, process.platform, false).filter(name => name !== "tool_search")).toEqual(["write", shell]);
});

it("保存工具选择保留平台占位符和显式指定的 Shell", async () => {
	for (const entries of [["$shell"], [shell], ["$shell", shell]]) {
		await writeConfigs(agentDir, { tools: { default_tools: ["read", ...entries] } });
		saveUserToolDefaults(["write", shell]);
		expect(JSON.parse(await readFile(settingsPath, "utf8")).default_tools).toEqual(["write", ...entries]);
	}
});

it("清空选择后不继承默认工具，保存其他设置也不丢失搜索排除项", async () => {
	await mkdir(path.dirname(settingsPath), { recursive: true });
	await writeFile(settingsPath, '\uFEFF{"extensions":[],"default_tools":["+codemode","-tool_search"]}');
	const workspace = new WorkspaceSettings(temp.path, false);
	saveUserToolDefaults([]);
	expect(JSON.parse((await readFile(settingsPath, "utf8")).trim()).extensions).toEqual([]);
	workspace.setDefaultModel("fixture", "test", "low");
	const saved = JSON.parse((await readFile(settingsPath, "utf8")).trim());
	expect(workspace.model.value.default_thinking_level).toBe("low");
	expect(saved.default_tools).toContain("-tool_search");
	expect(saved.default_tools).not.toContain("tool_search");
	expect(initialToolNames(new WorkspaceSettings(temp.path, false).tools, process.platform, false)).toEqual([]);
});

it("保存默认工具时不覆盖语法错误的全局设置", async () => {
	await mkdir(path.dirname(settingsPath), { recursive: true });
	const content = '{"extensions":[';
	await writeFile(settingsPath, content);
	expect(() => saveUserToolDefaults(["read"])).toThrow();
	expect(await readFile(settingsPath, "utf8")).toBe(content);
});

it("保存默认值不把自动搜索或旧配置中的搜索名称当作手动选择", async () => {
	await mkdir(path.dirname(settingsPath), { recursive: true });
	await writeFile(settingsPath, '{"default_tools":["tool_search","write"]}');
	saveUserToolDefaults(["tool_search", "read"]);
	expect(JSON.parse(await readFile(settingsPath, "utf8")).default_tools).toEqual(["read"]);
});
