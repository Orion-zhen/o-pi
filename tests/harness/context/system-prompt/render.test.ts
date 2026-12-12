import { mkdir } from "node:fs/promises";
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

async function build(profile: string) {
	const options: SystemPromptOptions = {
		cwd: temp.path, selectedTools: [], hiddenTools: [], toolGuidelines: {}, appendSystemPrompt: "", sections: {}, contextFiles: [], skills: [],
	};
	const { updates } = await prepareSystemPrompt({
		cwd: temp.path, isProjectTrusted: () => true, promptOptions: () => options,
	}, localSessionPrompt(profile), []);
	return getCurrentSystemPrompt(updates);
}

describe("system prompt", () => {
	it("子代理提示词采用 Agent Markdown 正文，不包含 frontmatter", async () => {
		const prompt = await build("---\nname: scout\ndescription: Scout agent\n---\nInspect the workspace.");
		expect(prompt).toContain("Inspect the workspace.");
		expect(prompt).not.toContain("description: Scout agent");
	});

	it("命名预设缺少 Agent Markdown 时拒绝启动", async () => {
		await expect(build("")).rejects.toThrow();
	});
});
