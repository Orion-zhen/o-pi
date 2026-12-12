import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { discoverAncestorPiSkillPaths } from "../../../../src/harness/context/skills/discovery.ts";
import { WorkspaceResources } from "../../../../src/harness/context/resources/catalog.ts";
import { useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-project-skills-");

it("受信项目从 cwd 的父目录到 Git 根补充技能", async () => {
	const repo = path.join(temp.path, "repo"), workspace = path.join(repo, "packages"), cwd = path.join(workspace, "app");
	const skills = (dir: string) => path.join(dir, ".pi", "skills");
	for (const dir of [temp.path, repo, workspace, cwd]) await mkdir(skills(dir), { recursive: true });
	await mkdir(path.join(repo, ".git"));
	const skillDir = path.join(skills(repo), "project-demo"), file = path.join(skillDir, "SKILL.md");
	await mkdir(skillDir);
	await writeFile(file, "---\nname: project-demo\ndescription: Project demo\n---\nBody\n");

	const skillPaths = discoverAncestorPiSkillPaths(cwd);
	expect(skillPaths).toEqual([skills(workspace), skills(repo)]);
	const loaded = new WorkspaceResources();
	for (const dir of skillPaths) loaded.extend("skills", dir, "project");
	expect([...loaded.skills.values()]).toMatchObject([{ name: "project-demo", filePath: file }]);
});
