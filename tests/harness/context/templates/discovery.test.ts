import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { openInteractiveSessionForTest } from "../../../helpers/interactive.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";
import { writeConfigs } from "../../../helpers/configs.ts";

const temp = useTempDir("o-pi-prompt-resources-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");

async function open(cwd: string, trusted: boolean) {
	setTestHome(temp.path);
	process.env.PI_OFFLINE = "1";
	const agentDir = process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	await writeConfigs(agentDir, { resources: { default_project_trust: trusted ? "always" : "never" } });
	const active = await openInteractiveSessionForTest(cwd);
	onTestFinished(() => active.dispose());
	return active;
}

it.each([true, false])("个人模板总是可用，项目模板和技能只从受信仓库加载（信任 %s）", async trusted => {
	const project = path.join(temp.path, "repo");
	const cwd = path.join(project, "packages", "app");
	const personal = path.join(temp.path, ".agents", "prompts");
	const prompts = path.join(project, ".agents", "prompts");
	const skill = path.join(project, ".pi", "skills", "review");
	const outside = path.join(temp.path, ".pi", "skills", "outside");
	for (const dir of [cwd, path.join(project, ".git"), personal, prompts, skill, outside]) await mkdir(dir, { recursive: true });
	await writeFile(path.join(personal, "ask.md"), "Ask $ARGUMENTS");
	await writeFile(path.join(prompts, "plan.md"), "Plan $1");
	await writeFile(path.join(skill, "SKILL.md"), "---\ndescription: Review changes\n---\nReview");
	await writeFile(path.join(outside, "SKILL.md"), "---\ndescription: Outside repository\n---\nOutside");
	const active = await open(cwd, trusted);
	const commands = active.commands.map(command => command.name);
	expect(commands).toContain("ask");
	expect(commands.includes("plan")).toBe(trusted);
	expect(commands.includes("skill:review")).toBe(trusted);
	expect(commands).not.toContain("skill:outside");
	expect(await active.runtime.session.input.preparePrompt('/plan "next release"')).toBe(trusted ? "Plan next release" : '/plan "next release"');
});

it.skipIf(process.platform === "win32")("项目只加载指向模板目录内的链接", async () => {
	const project = path.join(temp.path, "repo");
	const prompts = path.join(project, ".agents", "prompts");
	await mkdir(path.join(prompts, "shared"), { recursive: true });
	await writeFile(path.join(prompts, "shared", "ask.md"), "Ask");
	await writeFile(path.join(project, "outside.md"), "Outside");
	await symlink("shared/ask.md", path.join(prompts, "ask.md"));
	await symlink("../../outside.md", path.join(prompts, "outside.md"));

	const active = await open(project, true);
	expect(active.runtime.session.promptTemplates.map(template => template.name)).toEqual(["ask"]);
});
