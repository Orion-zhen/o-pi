import { writeFile } from "node:fs/promises";
import path from "node:path";
import { loadSkills, type SlashCommandInfo } from "@earendil-works/pi-coding-agent";
import { expect, it, onTestFinished } from "vitest";
import { RemoteProjectSkills } from "../../../src/harness/remote-workspaces/extensions/skills.ts";
import { homeSkillSummary } from "../../../src/tui/shell/snapshot.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("opi-home-skills-");

it("首页统计发现后的显式技能，SSH 同名原件按当前信任计数", async () => {
	const skillPaths = ["SKILL.md", "extra.md"].map(name => path.join(temp.path, name));
	for (const file of skillPaths) await writeFile(file, `---\nname: ${path.basename(file, ".md").toLowerCase()}\ndescription: local\n---\nbody`);
	const { skills } = loadSkills({ cwd: temp.path, agentDir: temp.path, skillPaths, includeDefaults: false });
	const commands: SlashCommandInfo[] = [];
	let trusted = false;
	const project = new RemoteProjectSkills({ skillSourceId: "test:/project", paths: path.posix,
		skillHeaders: async () => [{ path: "/project/extra/SKILL.md", content: "---\nname: extra\ndescription: remote\ndisable-model-invocation: true\n---" }],
		readSkill: async () => { throw new Error("统计时不应读取远端正文"); },
	});
	onTestFinished(() => project.dispose());
	const summary = homeSkillSummary({ getCommands: () => commands }, { isProjectTrusted: () => trusted }, project);
	expect(summary()).toBeUndefined();
	for (const skill of skills) commands.push({ name: `skill:${skill.name}`, source: "skill", sourceInfo: skill.sourceInfo });
	expect(summary()).toEqual({ totalCount: 2, modelInvocableCount: 2 });
	trusted = true;
	await project.discover(new Set(skills.map(skill => skill.name)), message => { throw new Error(message); });
	expect(summary()).toEqual({ totalCount: 2, modelInvocableCount: 1 });
	trusted = false;
	expect(summary()).toEqual({ totalCount: 2, modelInvocableCount: 2 });
});
