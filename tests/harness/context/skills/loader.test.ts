import { mkdir, realpath, rename, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { WorkspaceResources } from "../../../../src/harness/context/resources/catalog.ts";
import { describe, expect, it } from "vitest";
import { collectModelInvocableSkillIndex, loadSkill, selectSkills } from "../../../../src/harness/context/skills/loader.ts";
import { projectSkillHeaders, readProjectSkill } from "../../../../src/harness/context/skills/project-headers.ts";
import { RemoteProjectSkills } from "../../../../src/harness/runtime/workspace-bindings/remote/skills.ts";
import { useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-skill-loader-");

describe("skill loader", () => {
	it.skipIf(process.platform === "win32")("省略名称时沿用 Pi 发现路径的父目录，资源根仍指向原件", async () => {
		const original = path.join(temp.path, "original"), alias = path.join(temp.path, "review");
		await mkdir(original);
		await writeFile(path.join(original, "SKILL.md"), "---\ndescription: Review\n---\nbody\n");
		await symlink(original, alias, "dir");
		const resources = new WorkspaceResources();
		resources.extend("skills", alias, "project");
		const [candidate] = selectSkills([...resources.skills.values()], { isProjectTrusted: () => true });
		if (!candidate) throw new Error("Missing local skill");
		expect(candidate.name).toBe("review");
		expect(await loadSkill(candidate)).toMatchObject({ body: "body", root: await realpath(original) });
	});

	it.skipIf(process.platform === "win32")("远端发现遵循 Pi 的三种忽略文件，只发送技能头部并跳过符号链接", async () => {
		const dir = path.join(temp.path, ".pi", "skills");
		const names = ["git-hidden", "group/ignored", "group/fd-hidden", "group/keep", "other"];
		for (const name of names) {
			await mkdir(path.join(dir, name), { recursive: true });
			await writeFile(path.join(dir, name, "SKILL.md"), `---\r\nname: ${path.basename(name)}\r\ndescription: test\r\n---\r\nprivate body`);
		}
		await writeFile(path.join(dir, ".gitignore"), "/git-hidden/\n");
		await writeFile(path.join(dir, "group/.ignore"), "ignored/\nkeep/\n");
		await writeFile(path.join(dir, "group/.fdignore"), "!keep/\nfd-hidden/\n");
		await symlink(path.join(dir, "other"), path.join(dir, "linked"), "dir");
		const headers = await Array.fromAsync(projectSkillHeaders(temp.path));
		expect(headers.map(file => file.path).sort()).toEqual(["group/keep", "other"].map(name => path.join(dir, name, "SKILL.md")));
		expect(headers.every(file => !file.content.includes("private body"))).toBe(true);
	});

	it.skipIf(process.platform === "win32")("远端技能索引保留名称，撤销信任后排除远端技能", async () => {
		const project = new RemoteProjectSkills({ paths: path, skillSourceId: `test:${temp.path}`, readSkill: readProjectSkill, skillHeaders: () => Array.fromAsync(projectSkillHeaders(temp.path)) });
		const dir = path.join(temp.path, ".pi", "skills");
		await mkdir(dir, { recursive: true });
		await mkdir(path.join(temp.path, ".git"));
		await writeFile(path.join(dir, "SKILL.md"), '---\nname: "true"\ndescription: Remote skill\n---\nremote body');
		try {
			const resources = new WorkspaceResources();
			await project.discover(resources);
			const skills = [...resources.skills.values()];
			const [candidate] = selectSkills(skills, { isProjectTrusted: () => true }, project);
			expect(candidate).toMatchObject({ name: "true", path: path.join(dir, "SKILL.md") });
			if (!candidate) throw new Error("Missing remote skill");
			expect((await loadSkill(candidate)).body).toBe("remote body");
			expect(collectModelInvocableSkillIndex(skills, { isProjectTrusted: () => false }, project)).toEqual([]);
			await writeFile(candidate.path, "---\ndescription: Remote skill\n---\nremote body");
			await expect(loadSkill(candidate)).rejects.toThrow('skill frontmatter name "skills" does not match discovered name "true"');
			await rename(candidate.path, path.join(dir, "moved.md"));
			await symlink("moved.md", candidate.path);
			await expect(loadSkill(candidate)).rejects.toThrow("Project skill path changed");
		} finally {
			project.clear();
		}
	});
});
