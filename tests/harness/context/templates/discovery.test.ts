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
	expect([...active.runtime.session.resources.prompts.keys()]).toEqual(["ask"]);
});

it("模板保留未闭合引号，空参数使用默认值，切片中的参数不再次展开", async () => {
	const personal = path.join(temp.path, ".agents", "prompts");
	await mkdir(personal, { recursive: true });
	await writeFile(path.join(personal, "review.md"), '$1 | ${2:-默认} | ${@:3:2} | $5');
	const { runtime } = await open(temp.path, false);
	const input = String.raw`/review "a \"b\"" '' '$1' "未闭合 参数`;
	expect(await runtime.session.input.preparePrompt(input)).toBe('a "b" | 默认 | $1 "未闭合 | 参数');
});

it("模板按路径开关过滤，同名时项目模板优先", async () => {
	const project = path.join(temp.path, "project");
	const root = path.join(project, ".pi");
	const personal = path.join(temp.path, "agent", "prompts");
	await mkdir(path.join(root, "prompts"), { recursive: true });
	await mkdir(personal, { recursive: true });
	await writeFile(path.join(personal, "review.md"), "个人");
	await writeFile(path.join(root, "prompts", "review.md"), "项目");
	await writeFile(path.join(root, "prompts", "skip.md"), "忽略");
	await writeConfigs(root, { resources: { prompts: ["prompts", "!*.md", "+prompts/review.md", "+prompts/skip.md", "-prompts/skip.md"] } });
	const active = await open(project, true);
	expect(await active.runtime.session.input.preparePrompt("/review")).toBe("项目");
	expect(active.commands.some(command => command.name === "skip")).toBe(false);
});
