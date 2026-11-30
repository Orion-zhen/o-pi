import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { localSession } from "../../../src/harness/extensions/session.ts";
import agentsPrompts from "../../../src/harness/extensions/agents-prompts.ts";
import { registerExtension } from "../../helpers/extension.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";

function discover(cwd: string, trusted: boolean) {
	return registerExtension(pi => agentsPrompts(pi, localSession().templates())).handlers.get("resources_discover")?.({ cwd }, { cwd, isProjectTrusted: () => trusted });
}

let dir: string;
const temp = useTempDir("o-pi-prompt-resources-");
preserveEnv("HOME", "USERPROFILE");

beforeEach(() => {
	dir = temp.path;
	setTestHome(dir);
});

describe("agents prompt resource discovery", () => {
	it("加载 ~/.agents/prompts 下的用户 prompt templates", async () => {
		const prompt = path.join(dir, ".agents", "prompts", "ask.md");
		await mkdir(path.dirname(prompt), { recursive: true });
		await writeFile(prompt, "---\ndescription: Ask\n---\nAsk $ARGUMENTS");

		expect(await discover(dir, false)).toEqual({ promptPaths: [prompt] });
	});

	it("projectTrusted 开启后加载祖先 .agents/prompts", async () => {
		const project = path.join(dir, "repo");
		const nested = path.join(project, "src");
		const prompt = path.join(project, ".agents", "prompts", "plan.md");
		await mkdir(path.join(project, ".git"), { recursive: true });
		await mkdir(path.dirname(prompt), { recursive: true });
		await mkdir(nested, { recursive: true });
		await writeFile(prompt, "---\ndescription: Plan\n---\nPlan $1");

		expect(await discover(nested, false)).toEqual({ promptPaths: [] });
		expect(await discover(nested, true)).toEqual({ promptPaths: [prompt] });
	});

	it("项目扫描排除全局 ~/.agents/prompts", async () => {
		const prompt = path.join(dir, ".agents", "prompts", "home.md");
		await mkdir(path.dirname(prompt), { recursive: true });
		await mkdir(path.join(dir, ".git"), { recursive: true });
		await writeFile(prompt, "---\ndescription: Home\n---\nHome");

		expect(await discover(dir, true)).toEqual({ promptPaths: [prompt] });
	});

	it.skipIf(process.platform === "win32")("项目模板链接可指向 .. 开头的子目录，越出模板目录则被忽略", async () => {
		const project = path.join(dir, "repo");
		const outside = path.join(dir, "outside.md");
		const link = path.join(project, ".agents", "prompts", "outside.md");
		const inside = path.join(path.dirname(link), "..shared", "ask.md");
		const alias = path.join(path.dirname(link), "ask.md");
		await writeFile(outside, "---\ndescription: Outside\n---\nOutside");
		await mkdir(path.dirname(inside), { recursive: true });
		await writeFile(inside, "Ask");
		await symlink(inside, alias);
		await symlink(outside, link);

		expect(await discover(project, true)).toEqual({ promptPaths: [alias] });
	});
});
