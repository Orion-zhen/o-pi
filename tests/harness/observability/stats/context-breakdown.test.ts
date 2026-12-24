import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { sessionStats } from "../../../../src/harness/observability/stats/collector.ts";
import { configureModel } from "../../../helpers/model-fixture.ts";
import { writeConfigs } from "../../../helpers/configs.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";
import { startModelServer } from "../../../helpers/model-server.ts";
import { openTestSession } from "../../../helpers/session.ts";
import { createTestSession } from "../../../helpers/session-manager.ts";

const temp = useTempDir("opi-stats-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");

it("上下文报告区分空会话、手动加载技能、工具对话和压缩后的用量", async () => {
	setTestHome(temp.path);
	process.env.PI_OFFLINE = "1";
	const agentDir = process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	const skill = path.join(agentDir, "skills", "review");
	await mkdir(skill, { recursive: true });
	await writeFile(path.join(skill, "SKILL.md"), "---\ndescription: 审查代码\n---\n先检查项目说明。");
	await writeFile(path.join(temp.path, "AGENTS.md"), "使用中文回复。");
	await writeFile(path.join(temp.path, "README.md"), "项目说明里的 <|endoftext|> 是普通文本。");
	const server = await startModelServer(request => !request.tools?.length || request.messages.some(message => message.role === "tool")
		? { text: "已读", usage: { prompt_tokens: 15999, completion_tokens: 1, total_tokens: 16000 } }
		: { tool: "read", args: { path: "README.md" } });
	onTestFinished(() => server.close());
	await configureModel(agentDir, server.url, "fixture", { settings: { default_tools: ["read"] } });
	await writeConfigs(agentDir, { resources: { default_project_trust: "always" }, session: { compaction: { enabled: false, keep_recent_tokens: 1 } } });
	await writeFile(path.join(agentDir, "configs", "auto-title.jsonc"), '{"enabled":false}');
	const { session, workspace, dispose } = await openTestSession(createTestSession(temp.path));
	onTestFinished(dispose);
	const { signal } = new AbortController();
	const report = () => sessionStats(session, workspace, signal);
	const empty = await report();
	expect(empty).toMatchObject({ turns: null, cache: {}, context: { percent: 0, contextWindow: 128000 } });
	expect(empty.usage.costUsd).toBeUndefined();

	await session.prompt({ kind: "skill", name: "review", task: "" }, "followUp");
	const skills = (await report()).context.items.map(item => item.id);
	expect(skills).toContain("skills");
	expect(skills).not.toContain("conversation_history");

	await session.prompt("阅读项目说明", "followUp");
	const { context: stats } = await report();
	expect(stats).toMatchObject({ confidence: "mixed", totalTokens: 16000, remainingTokens: 112000, percent: 12.5 });
	expect(stats.items.map(item => item.id)).toEqual(expect.arrayContaining([
		"system", "project_context", "tool_definitions", "skills", "conversation_history",
		"tool_calls", "tool_outputs", "current_user", "unknown_delta",
	]));
	await session.recovery.compact();
	const { context: compacted } = await report();
	expect(compacted.confidence).toBe("estimated");
	expect(compacted).not.toHaveProperty("percent");
});
