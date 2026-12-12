import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getAgentDir } from "../../../../src/harness/platform/storage/agent-paths.ts";
import { expect, it, vi } from "vitest";
import { localSession } from "../../../../src/harness/runtime/workspace-bindings/local.ts";
import { bindSubagent } from "../../../../src/harness/tools/subagent/register.ts";
import { createSessionEvents } from "../../../../src/harness/session/events.ts";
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
	await writeFile(path.join(userAgents, "scout.md"), preset("scout", "User scout", "model: test/fast\ntools: read, ls, grep"));
	await writeFile(path.join(ignored, "review.md"), preset("review", "Project review", "tools: grep"));
	await writeFile(path.join(userAgents, "writer.md"), preset("writer", "No tools", "tools:"));
	await writeFile(invalid, preset("invalid", "Missing tools", ""));

	const { command } = bindSubagent(() => {}, { events: createSessionEvents(), appendUsage() {}, getActiveTools: () => [], getThinkingLevel: () => "off",
		getAllTools: () => [{ name: "read" }, { name: "grep" }],
	}, localSession().agentWorkspace);
	const notify = vi.fn<(message: string) => void>();
	await command.handler("", { model: undefined, ui: { notify } });
	const text = notify.mock.calls[0]?.[0];
	expect(text).toContain("scout - User scout");
	expect(text).toContain("model: test/fast\n  tools: read, grep");
	expect(text).toContain("writer - No tools");
	expect(text).toContain("tools: (none)");
	expect(text).not.toContain("Project review");
	expect(text).toContain(`${invalid}: tools is required.`);
});
