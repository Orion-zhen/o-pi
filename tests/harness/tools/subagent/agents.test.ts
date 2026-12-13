import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getAgentDir } from "../../../../src/harness/platform/storage/agent-paths.ts";
import { expect, it } from "vitest";
import { queryAgentsSummary } from "../../../../src/harness/tools/subagent/commands.ts";
import { useTempDir, useTestConfigs } from "../../../helpers/lifecycle.ts";

const project = useTempDir("opi-agent-catalog-");
useTestConfigs();

function preset(name: string, description: string, fields: string) {
	return `---\nname: ${name}\ndescription: ${description}\n${fields}\n---\nFollow the task.`;
}

it("/agents 只列出用户预设、实际模型和可用工具，坏定义不隐藏有效预设", async () => {
	const userAgents = path.join(getAgentDir(), "agents");
	const ignored = path.join(project.path, ".pi", "agents");
	await mkdir(userAgents, { recursive: true });
	await mkdir(ignored, { recursive: true });
	const invalid = path.join(userAgents, "invalid.md");
	await writeFile(path.join(userAgents, "scout.md"), preset("scout", "User scout", "model: test/fast\ntools: read, unregistered, grep"));
	await writeFile(path.join(ignored, "review.md"), preset("review", "Project review", "tools: grep"));
	await writeFile(path.join(userAgents, "writer.md"), preset("writer", "No tools", "tools:"));
	await writeFile(invalid, preset("invalid", "Missing tools", ""));

	const text = await queryAgentsSummary({ getAllTools: () => [{ name: "read" }, { name: "grep" }] }, undefined);
	expect(text).toContain("scout - User scout");
	expect(text).toContain("model: test/fast\n  tools: read, grep");
	expect(text).toContain("writer - No tools");
	expect(text).toContain("tools: (none)");
	expect(text).not.toContain("Project review");
	expect(text).toContain(`${invalid}: tools is required.`);
});

it("/agents 按文件名保留首个同名预设，按预设名列出结果并提示重复文件", async () => {
	const dir = path.join(getAgentDir(), "agents");
	await mkdir(dir, { recursive: true });
	const duplicate = path.join(dir, "03.md");
	await writeFile(duplicate, preset("writer", "Ignored", "tools:"));
	await writeFile(path.join(dir, "02.md"), preset("scout", "Inspect", "tools: read"));
	await writeFile(path.join(dir, "01.md"), preset("writer", "Write", "tools:"));

	const text = await queryAgentsSummary({ getAllTools: () => [{ name: "read" }] }, undefined);
	expect(text).toMatch(/^scout - Inspect[\s\S]*\nwriter - Write/);
	expect(text).not.toContain("writer - Ignored");
	expect(text).toContain(`Duplicate agent ignored: writer (${duplicate})`);
});
