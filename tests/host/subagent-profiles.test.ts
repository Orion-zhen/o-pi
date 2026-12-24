import { mkdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { agentsDirectory, discoverAgents, readAgentFiles } from "../../src/harness/context/resources/agents.ts";
import { saveSubagentProfile } from "../../src/host/config/subagent-profiles.ts";
import { useTestHome, useTestConfigs } from "../helpers/lifecycle.ts";

useTestConfigs();
const home = useTestHome();
const file = "scout.md";
const pi = { action: "saveSubagentProfile", source: "pi", file } as const;
const profile = "---\nname: scout\ndescription: Find files\ntools: read, grep\n---\nInstructions";

it("编辑被覆盖的共享预设后，删除 Pi 预设使共享版本生效", async () => {
	const dir = join(home.path, ".agents", "agents");
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, file), profile);
	const local = profile.replace("Find files", "Pi scout");
	await saveSubagentProfile({ ...pi, original: null, content: local });
	const edited = profile.replace("tools:", "project-context: false\ntools:");
	await saveSubagentProfile({ action: "saveSubagentProfile", source: "agents", file, original: profile, content: edited });
	expect((await discoverAgents()).agents).toMatchObject([{ description: "Pi scout", projectContext: true }]);
	await saveSubagentProfile({ ...pi, original: local, content: null });
	expect((await discoverAgents()).agents).toMatchObject([{ description: "Find files", projectContext: false }]);
});

it("预设在编辑期间被外部修改，保存和删除都不会覆盖新内容", async () => {
	await saveSubagentProfile({ ...pi, original: null, content: profile });
	const path = join(agentsDirectory("pi"), file);
	const external = profile.replace("Find files", "Review code");
	await writeFile(path, external);
	await expect(saveSubagentProfile({ ...pi, original: profile, content: profile.replace("grep", "find") })).rejects.toThrow("已被修改");
	await expect(saveSubagentProfile({ ...pi, original: profile, content: null })).rejects.toThrow("已被修改");
	expect(await readFile(path, "utf8")).toBe(external);
});

it("预设被替换成链接后只读，保存不会替换链接", async () => {
	const dir = agentsDirectory("pi");
	await saveSubagentProfile({ ...pi, original: null, content: profile });
	const target = join(home.path, file);
	await rename(join(dir, file), target);
	await symlink(target, join(dir, file));
	await expect(saveSubagentProfile({ ...pi, original: profile, content: profile.replace("grep", "find") })).rejects.toThrow("普通文件");
	expect((await readAgentFiles()).files).toMatchObject([{ file, link: true }]);
});
