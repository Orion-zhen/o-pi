import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { BuildSystemPromptOptions } from "../../../../src/harness/context/system-prompt/options.ts";
import { beforeEach, describe, expect, it } from "vitest";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";

import { localPrompt } from "../../../../src/harness/context/system-prompt/service.ts";
import { normalizeBuildSystemPromptOptions } from "../../../../src/harness/context/system-prompt/options.ts";
import { preparedSections } from "../../../../src/harness/context/system-prompt/sections.ts";

preserveEnv("PI_SUBAGENT_CHILD", "PI_CODING_AGENT_DIR", "HOME", "USERPROFILE");
const temp = useTempDir("o-pi-system-prompt-");

beforeEach(async () => {
	const agentDir = temp.path;
	process.env.PI_CODING_AGENT_DIR = path.join(agentDir, "agent");
	setTestHome(agentDir);
	await mkdir(path.join(agentDir, "agent", "agents"), { recursive: true });
});

async function build(options: BuildSystemPromptOptions) {
	const normalized = normalizeBuildSystemPromptOptions(options);
	await localPrompt.prepare(normalized, { cwd: options.cwd, isProjectTrusted: () => true });
	return Object.values(preparedSections(normalized)).join("\n");
}

describe("system prompt", () => {
	it("子代理提示词采用 Agent Markdown 正文，不包含 frontmatter", async () => {
		process.env.PI_SUBAGENT_CHILD = "preset";
		const prompt = await build({ cwd: "/repo", customPrompt: "---\nname: scout\ndescription: Scout agent\n---\nInspect the workspace." });
		expect(prompt).toContain("Inspect the workspace.");
		expect(prompt).not.toContain("description: Scout agent");
	});

	it("命名预设缺少 Agent Markdown 时拒绝启动", async () => {
		process.env.PI_SUBAGENT_CHILD = "preset";
		await expect(build({ cwd: "/repo" })).rejects.toThrow();
	});
});
