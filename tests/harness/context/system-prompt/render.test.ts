import { execFileSync } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";

import { localSessionPrompt } from "../../../../src/harness/context/system-prompt/local.ts";
import type { SystemPromptOptions } from "../../../../src/harness/context/system-prompt/options.ts";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { prepareSystemPrompt } from "../../../../src/harness/context/system-prompt/current.ts";

preserveEnv("PI_CODING_AGENT_DIR", "HOME", "USERPROFILE");
const temp = useTempDir("o-pi-system-prompt-");

beforeEach(async () => {
	const agentDir = temp.path;
	process.env.PI_CODING_AGENT_DIR = path.join(agentDir, "agent");
	setTestHome(agentDir);
	await mkdir(path.join(agentDir, "agent", "agents"), { recursive: true });
});

async function build(profile?: string, cwd = temp.path) {
	const options: SystemPromptOptions = {
		cwd, selectedTools: [], hiddenTools: [], toolGuidelines: {}, appendSystemPrompt: "", sections: {}, contextFiles: [], skills: [],
	};
	const { updates } = await prepareSystemPrompt({
		cwd, isProjectTrusted: () => true, promptOptions: () => options,
	}, localSessionPrompt(profile), []);
	return getCurrentSystemPrompt(updates);
}

describe("system prompt", () => {
	it.skipIf(process.platform === "win32")("同一指令的软链接只注入一次，同内容的独立文件仍保留", async () => {
		const file = path.join(temp.path, "AGENTS.md");
		const cwd = path.join(temp.path, "project");
		await mkdir(cwd);
		await writeFile(file, "SHARED_RULE");
		await symlink(file, path.join(temp.path, "agent", "AGENTS.md"));
		await writeFile(path.join(cwd, "AGENTS.md"), "SHARED_RULE");
		expect((await build(undefined, cwd)).match(/SHARED_RULE/g)).toHaveLength(2);
	});

	it("内嵌 worktree 的同名指令替代主仓库指令", async () => {
		const git = (...args: string[]) => execFileSync("git", args, { cwd: temp.path, windowsHide: true });
		git("init", "-q");
		await writeFile(path.join(temp.path, "AGENTS.md"), "MAIN_RULE");
		git("add", "AGENTS.md");
		git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "init", "--no-gpg-sign");
		git("worktree", "add", "-q", "--detach", "feature");
		const cwd = path.join(temp.path, "feature");
		await writeFile(path.join(cwd, "AGENTS.md"), "FEATURE_RULE");
		const prompt = await build(undefined, cwd);
		expect(prompt).toContain("FEATURE_RULE");
		expect(prompt).not.toContain("MAIN_RULE");
	});

	it("子代理提示词采用 Agent Markdown 正文，不包含 frontmatter", async () => {
		const prompt = await build("---\nname: scout\ndescription: Scout agent\n---\nInspect the workspace.");
		expect(prompt).toContain("Inspect the workspace.");
		expect(prompt).not.toContain("description: Scout agent");
	});

	it("命名预设缺少 Agent Markdown 时拒绝启动", async () => {
		await expect(build("")).rejects.toThrow();
	});
});
