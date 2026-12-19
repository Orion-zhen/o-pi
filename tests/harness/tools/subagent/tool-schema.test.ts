import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { getAgentDir } from "../../../../src/harness/platform/storage/agent-paths.ts";
import { openWorkspaceSession } from "../../../../src/harness/runtime/open-session.ts";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { prepareAgent } from "../../../../src/harness/tools/subagent/profiles/prepare.ts";
import { useTestConfigs, useTestHome } from "../../../helpers/lifecycle.ts";
import { configureModel } from "../../../helpers/model-fixture.ts";
import { startModelServer } from "../../../helpers/model-server.ts";
import { writeMcpFixture } from "../../../helpers/mcp-fixture.ts";

const home = useTestHome();
useTestConfigs();

it.each(["general", "preset", "isolated", "assigned"])("%s 子会话按委派配置加载指令，不额外启用默认工具或 MCP", async mode => {
	const agent = getAgentDir();
	const cwd = path.join(home.path, "project");
	await mkdir(path.join(cwd, ".pi"), { recursive: true });
	await writeFile(path.join(agent, "AGENTS.md"), "personal-rules");
	await writeFile(path.join(cwd, "AGENTS.md"), "project-rules");
	await writeFile(path.join(agent, "APPEND_SYSTEM.md"), "personal-append");
	await writeFile(path.join(cwd, ".pi/SYSTEM.md"), "project-role");
	const name = mode === "general" || mode === "assigned" ? undefined : "scout";
	const assigned = mode === "assigned" ? ["mcp__probe__probe"] : [];
	if (name) {
		await mkdir(path.join(agent, "agents"));
		const context = mode === "isolated" ? "project-context: false\n" : "";
		await writeFile(path.join(agent, "agents/scout.md"), `---\nname: scout\ndescription: Inspect files\nmodel: fixture/test:high\ntools:\n${context}---\nprofile-role`);
	}
	const script = await writeMcpFixture(agent);
	await writeFile(path.join(agent, "mcp.json"), JSON.stringify({ mcpServers: { probe: { command: process.execPath, args: [script], exposure: "direct" } } }));
	const server = await startModelServer(() => ({ text: "done" }));
	try {
		await configureModel(agent, server.url, "fixture", { reasoning: true, settings: { default_tools: ["subagent", "read"] } });
		const { profile, tools, model } = name ? await prepareAgent(name, {
			tools: ["read", "subagent"], thinkingLevel: "low", codexSpeed: null, warnings: [],
		}) : { profile: undefined, tools: assigned, model: undefined };
		const ui = { notify() {}, async select() { return undefined; }, async input() { return undefined; } };
		const runtime = await openWorkspaceSession(SessionManager.create(cwd), {
			trust: new Map([[cwd, true]]), remote: undefined, signal: new AbortController().signal,
			event: { type: "session_start", reason: "startup" }, cachedScope: undefined,
			mcp: { changed() {}, openUrl() {} }, onModels() {},
			host: { kind: "subagent", ui, parentApproval: async () => ({ kind: "denied" }), tools, profile, selection: { model, thinkingLevel: "low" } },
		});
		try {
			await runtime.session.start();
			expect(runtime.session.thinkingLevel).toBe(name ? "high" : "low");
			await runtime.session.prompt("inspect");
		} finally { await runtime.dispose(); }
		const request = server.requests[0];
		expect(request?.tools?.map(tool => tool.function.name) ?? []).toEqual(assigned);
		const content = JSON.stringify(request?.messages);
		expect(request?.messages.at(-1)).toMatchObject({ role: "user", content: [{ type: "text", text: "inspect" }] });
		if (name) {
			expect(content).toContain("profile-role");
			expect(content).not.toContain("description: Inspect files");
		}
		for (const rule of ["project-role", "personal-append"]) expect(content.includes(rule)).toBe(!name);
		for (const rule of ["personal-rules", "project-rules"]) expect(content.includes(rule)).toBe(mode !== "isolated");
	} finally { await server.close(); }
});
