import { execFileSync } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { useTestConfigs, useTestHome } from "../../../helpers/lifecycle.ts";
import { getAgentDir } from "../../../../src/harness/platform/storage/agent-paths.ts";
import { localSessionPrompt } from "../../../../src/harness/context/system-prompt/local.ts";
import type { SystemPromptOptions } from "../../../../src/harness/context/system-prompt/options.ts";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { prepareSystemPrompt } from "../../../../src/harness/context/system-prompt/current.ts";

const temp = useTestHome();
useTestConfigs();

async function build(cwd: string) {
	const options: SystemPromptOptions = {
		selectedTools: [], visibleTools: [], toolGuidelines: [], discovery: {}, skills: new Map(),
	};
	const { updates } = await prepareSystemPrompt({
		cwd, isProjectTrusted: () => true, promptOptions: () => options,
	}, localSessionPrompt(), []);
	return getCurrentSystemPrompt(updates);
}

describe("system prompt", () => {
	it.skipIf(process.platform === "win32")("同一指令的软链接只注入一次，同内容的独立文件仍保留", async () => {
		const file = path.join(temp.path, "AGENTS.md");
		const cwd = path.join(temp.path, "project");
		await mkdir(cwd);
		await writeFile(file, "SHARED_RULE");
		await symlink(file, path.join(getAgentDir(), "AGENTS.md"));
		await writeFile(path.join(cwd, "AGENTS.md"), "SHARED_RULE");
		expect((await build(cwd)).match(/SHARED_RULE/g)).toHaveLength(2);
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
		const prompt = await build(cwd);
		expect(prompt).toContain("FEATURE_RULE");
		expect(prompt).not.toContain("MAIN_RULE");
	});
});
