import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getAgentDir } from "../../../../src/harness/platform/storage/agent-paths.ts";
import { expect, it } from "vitest";
import { queryAgentsSummary } from "../../../../src/harness/tools/subagent/commands.ts";
import { useTestHome, useTestConfigs } from "../../../helpers/lifecycle.ts";

useTestConfigs();
const home = useTestHome();

function preset(name: string, description: string, fields: string) {
	return `---\nname: ${name}\ndescription: ${description}\n${fields}\n---\nFollow the task.`;
}

it("/agents 按名称优先使用有效的 Pi 预设，坏定义不遮挡共享预设", async () => {
	const pi = path.join(getAgentDir(), "agents");
	const shared = path.join(home.path, ".agents", "agents");
	await mkdir(pi, { recursive: true });
	await mkdir(shared, { recursive: true });
	const invalid = path.join(pi, "writer.md");
	await writeFile(path.join(pi, "scout.md"), preset("scout", "User scout", "model: test/fast\ntools: read, unregistered, grep"));
	await writeFile(path.join(shared, "reader.md"), preset("scout", "Shared scout", "tools: read"));
	await writeFile(path.join(shared, "writer.md"), preset("writer", "No tools", "tools:"));
	await writeFile(invalid, preset("writer", "Writer", 'tools: write\nproject-context: "false"'));

	const text = await queryAgentsSummary({ getAllTools: () => [{ name: "read" }, { name: "grep" }] }, undefined);
	expect(text).toContain("scout - User scout");
	expect(text).toContain("model: test/fast\n  tools: read, grep");
	expect(text).toContain("writer - No tools");
	expect(text).toContain("tools: (none)");
	expect(text).not.toContain("Shared scout");
	expect(text).toContain(`${invalid}: project-context must be a boolean.`);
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
