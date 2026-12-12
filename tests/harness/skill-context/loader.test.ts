import { mkdir, realpath, rename, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { WorkspaceResources } from "../../../src/harness/project-resources/catalog.ts";
import { describe, expect, it } from "vitest";
import { collectModelInvocableSkillIndex, indexedSkills, loadSkill, selectSkills } from "../../../src/harness/skill-context/loader.ts";
import { projectSkillHeaders, readProjectSkill } from "../../../src/harness/skill-context/project-headers.ts";
import { RemoteProjectSkills } from "../../../src/harness/remote-workspaces/bindings/skills.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-skill-loader-");

function readSkills(paths: string[]) {
	const resources = new WorkspaceResources();
	for (const file of paths) resources.extend("skills", file, "project");
	return [...resources.skills.values()];
}

describe("skill loader", () => {
	it("模型索引列出 Pi 选中的本机技能，不列仅手动技能", async () => {
		const skillPaths = ["user", "project", "manual"].map(name => path.join(temp.path, `${name}.md`));
		for (const file of skillPaths) {
			const source = path.basename(file, ".md");
			await writeFile(file, `---\nname: ${source === "manual" ? "manual" : "review"}\ndescription: ${source}\ndisable-model-invocation: ${source === "manual"}\n---\nbody`);
		}
		const skills = readSkills(skillPaths);
		expect(collectModelInvocableSkillIndex(skills, { isProjectTrusted: () => false })).toEqual([{ name: "review", description: "user" }]);
	});

	it.skipIf(process.platform === "win32")("省略名称时沿用 Pi 发现路径的父目录，资源根仍指向原件", async () => {
		const original = path.join(temp.path, "original"), alias = path.join(temp.path, "review");
		await mkdir(original);
		await writeFile(path.join(original, "SKILL.md"), "---\ndescription: Review\n---\nbody\n");
		await symlink(original, alias, "dir");
		const skills = readSkills([alias]);
		const [candidate] = indexedSkills(skills);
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

	it.skipIf(process.platform === "win32")("远端技能的 SDK 命令索引保留名称，撤销信任后排除暂存副本", async () => {
		const project = new RemoteProjectSkills({ paths: path, skillSourceId: `test:${temp.path}`, readSkill: readProjectSkill, skillHeaders: () => Array.fromAsync(projectSkillHeaders(temp.path)) });
		const dir = path.join(temp.path, ".pi", "skills");
		await mkdir(dir, { recursive: true });
		await mkdir(path.join(temp.path, ".git"));
		await writeFile(path.join(dir, "SKILL.md"), '---\nname: "true"\ndescription: Remote skill\n---\nremote body');
		try {
			const [indexFile] = await project.discover(new Set(), (message) => { throw new Error(message); });
			if (!indexFile) throw new Error("Missing SDK skill index");
			const skills = readSkills([path.dirname(indexFile)]);
			expect(skills.map(skill => skill.name)).toEqual(["true"]);
			const [candidate] = selectSkills(indexedSkills(skills), { isProjectTrusted: () => true }, project);
			if (!candidate) throw new Error("Missing remote skill");
			expect((await loadSkill(candidate)).body).toBe("remote body");
			expect(collectModelInvocableSkillIndex(skills, { isProjectTrusted: () => false }, project)).toEqual([]);
			await writeFile(candidate.path, "---\ndescription: Remote skill\n---\nremote body");
			await expect(loadSkill(candidate)).rejects.toThrow('skill frontmatter name "skills" does not match discovered name "true"');
			await rename(candidate.path, path.join(dir, "moved.md"));
			await symlink("moved.md", candidate.path);
			await expect(loadSkill(candidate)).rejects.toThrow("Project skill path changed");
		} finally {
			await project.dispose();
		}
	});
});
