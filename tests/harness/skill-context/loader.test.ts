import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadSkillsFromDir, type Skill, type SlashCommandInfo } from "@earendil-works/pi-coding-agent";
import { beforeEach, describe, expect, it } from "vitest";
import { collectModelInvocableSkillIndex, collectSkillCandidates, loadSkill } from "../../../src/harness/skill-context/loader.ts";
import { projectSkillHeaders } from "../../../src/harness/skill-context/project-headers.ts";
import { RemoteProjectSkills } from "../../../src/harness/skill-context/remote-project.ts";
import { NodeNativeFileSystem } from "../../../src/harness/filesystem/platform/node/native-filesystem.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

let tempDir: string;
const temp = useTempDir("o-pi-skill-loader-");
const userSkillPath = path.resolve("user", "SKILL.md");
const projectSkillPath = path.resolve("project", "SKILL.md");

beforeEach(() => {
	tempDir = temp.path;
});

describe("skill loader", () => {
	it("从 getCommands() 的 skill source 发现并 strip skill: 前缀", () => {
		const skillPath = path.join(tempDir, "demo", "SKILL.md");
		const candidates = collectSkillCandidates([skillCommand("skill:demo", skillPath)]);
		expect(candidates).toMatchObject([{ name: "demo", path: skillPath, scope: "user" }]);
	});

	it("同名时 project skill 始终覆盖 user skill", () => {
		const user = skillCommand("skill:demo", userSkillPath, "user");
		const project = skillCommand("skill:demo", projectSkillPath, "project");
		expect(collectSkillCandidates([user, project])).toMatchObject([
			{ name: "demo", path: projectSkillPath, scope: "project" },
		]);
		expect(collectSkillCandidates([project, user])).toMatchObject([
			{ name: "demo", path: projectSkillPath, scope: "project" },
		]);
	});

	it("host 侧读取 SKILL.md，body 不含 frontmatter", async () => {
		const dir = path.join(tempDir, "demo");
		await mkdir(dir);
		const skillPath = path.join(dir, "SKILL.md");
		await writeFile(skillPath, "---\nname: demo\ndescription: desc\ndisable-model-invocation: false\n---\n\nbody\n");
		const loaded = await loadSkill({ name: "demo", path: skillPath, scope: "user" });
		expect(loaded).toMatchObject({ name: "demo", description: "desc", path: skillPath, root: dir, body: "body", scope: "user" });
		expect(loaded.disableModelInvocation).toBe(false);
		expect(loaded.contentHash).toMatch(/^[a-f0-9]{64}$/);
	});

	it("始终完整加载正文，不使用配置或长度上限", async () => {
		const dir = path.join(tempDir, "large");
		await mkdir(dir);
		const skillPath = path.join(dir, "SKILL.md");
		const body = "x".repeat(25_000);
		await writeFile(skillPath, `---\nname: large\ndescription: desc\ndisable-model-invocation: false\n---\n${body}\n`);
		const loaded = await loadSkill({ name: "large", path: skillPath, scope: "project" });
		expect(loaded.body).toBe(body);
	});

	it("模型索引直接使用 Pi 已解析的调用策略", () => {
		const skills = [piSkill("allowed", false), piSkill("hidden", true)];
		expect(collectModelInvocableSkillIndex(skills)).toEqual([{ name: "allowed", description: "allowed desc" }]);
	});

	it.skipIf(process.platform === "win32")("远端发现遵循 Pi 的三种忽略文件，只发送技能头部并跳过符号链接", async () => {
		const dir = path.join(tempDir, ".pi", "skills");
		const names = ["git-hidden", "group/ignored", "group/fd-hidden", "group/keep", "other"];
		for (const name of names) {
			await mkdir(path.join(dir, name), { recursive: true });
			await writeFile(path.join(dir, name, "SKILL.md"), `---\r\nname: ${path.basename(name)}\r\ndescription: test\r\n---\r\nprivate body`);
		}
		await writeFile(path.join(dir, ".gitignore"), "/git-hidden/\n");
		await writeFile(path.join(dir, "group/.ignore"), "ignored/\nkeep/\n");
		await writeFile(path.join(dir, "group/.fdignore"), "!keep/\nfd-hidden/\n");
		const expected = loadSkillsFromDir({ dir, source: "project" }).skills.map(skill => skill.filePath).sort();
		expect(expected).toEqual(["group/keep", "other"].map(name => path.join(dir, name, "SKILL.md")));
		await symlink(path.join(dir, "other"), path.join(dir, "linked"), "dir");
		const headers = await projectSkillHeaders(tempDir);
		expect(headers.map(file => file.path).sort()).toEqual(expected);
		expect(headers.every(file => !file.content.includes("private body"))).toBe(true);
	});

	it.skipIf(process.platform === "win32")("远端技能的 SDK 命令索引保留名称，撤销信任后排除暂存副本", async () => {
		const project = new RemoteProjectSkills({ host: "test", root: tempDir, native: new NodeNativeFileSystem(), skillHeaders: () => projectSkillHeaders(tempDir) });
		const dir = path.join(tempDir, ".pi", "skills");
		await mkdir(dir, { recursive: true });
		await mkdir(path.join(tempDir, ".git"));
		await writeFile(path.join(dir, "SKILL.md"), '---\nname: "true"\ndescription: Remote skill\n---\nremote body');
		try {
			const [indexFile] = await project.discover(new Set(), (message) => { throw new Error(message); });
			if (!indexFile) throw new Error("Missing SDK skill index");
			const { skills } = loadSkillsFromDir({ dir: path.dirname(indexFile), source: "project" });
			expect(skills.map(skill => skill.name)).toEqual(["true"]);
			const [candidate] = collectSkillCandidates(skills, project, true);
			if (!candidate) throw new Error("Missing remote skill");
			expect((await loadSkill(candidate)).body).toBe("remote body");
			expect(collectModelInvocableSkillIndex(skills, project, false)).toEqual([]);
		} finally {
			await project.dispose();
		}
	});
});

function piSkill(name: string, disableModelInvocation: boolean): Skill {
	const filePath = path.join(tempDir, name, "SKILL.md");
	return {
		name,
		description: `${name} desc`,
		filePath,
		baseDir: path.dirname(filePath),
		disableModelInvocation,
		sourceInfo: { path: filePath, source: "user", scope: "user", origin: "top-level" },
	};
}

function skillCommand(name: string, filePath: string, scope: "user" | "project" = "user"): SlashCommandInfo {
	return {
		name,
		description: "desc",
		source: "skill",
		sourceInfo: { path: filePath, source: scope, scope, origin: "top-level" },
	};
}
