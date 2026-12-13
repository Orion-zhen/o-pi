import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { WorkspaceSettings } from "../../../../src/harness/session/settings/workspace.ts";
import { beforeEach, expect, it } from "vitest";
import { initialToolNames, localToolEntries, saveUserToolDefaults } from "../../../../src/harness/tools/defaults/config.ts";
import { writeConfigs } from "../../../helpers/configs.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-tool-defaults-");
preserveEnv("PI_CODING_AGENT_DIR");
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

it("项目配置可在用户工具列表上增减或替换列表", async () => {
	await writeConfigs(agentDir, { tools: { default_tools: ["read", "bash"] } });
	const settings = new WorkspaceSettings(temp.path, true);
	expect(initialToolNames(settings.tools, false)).toContain("bash");
	await writeConfigs(path.join(temp.path, ".pi"), { tools: { default_tools: ["-bash"] } });
	settings.reload();
	expect(initialToolNames(settings.tools, false).filter(name => name !== "tool_search")).toEqual(["read"]);
	await writeConfigs(path.join(temp.path, ".pi"), { tools: { default_tools: ["write", "+bash"] } });
	settings.reload();
	expect(initialToolNames(settings.tools, false).filter(name => name !== "tool_search")).toEqual(["write", "bash"]);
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
	expect(initialToolNames(new WorkspaceSettings(temp.path, false).tools, false)).toEqual([]);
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
