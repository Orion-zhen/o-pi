import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadSkills } from "@earendil-works/pi-coding-agent";
import { registerExtension } from "../../helpers/extension.ts";
import { expect, it } from "vitest";
import projectSkillsExtension from "../../../src/harness/extensions/project-skills.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-project-skills-");

it("受信项目从 cwd 的父目录到 Git 根补充技能，未受信项目不加载祖先技能", async () => {
	const repo = path.join(temp.path, "repo"), workspace = path.join(repo, "packages"), cwd = path.join(workspace, "app");
	const skills = (dir: string) => path.join(dir, ".pi", "skills");
	for (const dir of [temp.path, repo, workspace, cwd]) await mkdir(skills(dir), { recursive: true });
	await mkdir(path.join(repo, ".git"));
	const skillDir = path.join(skills(repo), "project-demo"), file = path.join(skillDir, "SKILL.md");
	await mkdir(skillDir);
	await writeFile(file, "---\nname: project-demo\ndescription: Project demo\n---\nBody\n");

	const discover = registerExtension(projectSkillsExtension).handlers.get("resources_discover");
	if (!discover) throw new Error("Missing resources_discover handler");
	const event = { type: "resources_discover", cwd, reason: "startup" };
	expect(await discover(event, { isProjectTrusted: () => false })).toEqual({ skillPaths: [] });
	const { skillPaths } = await discover(event, { isProjectTrusted: () => true }) as { skillPaths: string[] };
	expect(skillPaths).toEqual([skills(workspace), skills(repo)]);
	const loaded = loadSkills({ cwd, agentDir: path.join(temp.path, "agent"), skillPaths, includeDefaults: false });
	expect(loaded.skills).toMatchObject([{ name: "project-demo", filePath: file }]);
});
