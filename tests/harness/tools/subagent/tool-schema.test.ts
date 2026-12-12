import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { openWorkspaceSession } from "../../../../src/harness/runtime/open-session.ts";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";
import { startModelServer } from "../../../helpers/model-server.ts";

const temp = useTempDir("opi-child-tools-");
preserveEnv("PI_SUBAGENT_CHILD", "HOME", "USERPROFILE", "PI_CODING_AGENT_DIR");

it.each(["general", "preset"])("%s 子会话不注册递归委派，空选择不会被默认工具或 MCP 扩大", async mode => {
	setTestHome(temp.path);
	process.env.PI_SUBAGENT_CHILD = mode;
	const agent = process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	const cwd = path.join(temp.path, "project");
	await Promise.all([mkdir(agent), mkdir(path.join(cwd, ".pi"), { recursive: true })]);
	const server = await startModelServer(() => ({ text: "done" }));
	const ui = { notify() {}, async select() { return undefined; }, async input() { return undefined; } };
	try {
		await writeFile(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions",
			apiKey: "fixture", baseUrl: server.url, models: [{ id: "test", reasoning: true }] } } }));
		await writeFile(path.join(agent, "settings.json"), JSON.stringify({ defaultTools: ["subagent", "read"] }));
		await writeFile(path.join(cwd, "AGENTS.md"), "project-rules");
		await writeFile(path.join(cwd, ".pi/SYSTEM.md"), "project-role");
		const script = path.resolve("tests/helpers/slow-mcp.mjs");
		await writeFile(path.join(agent, "mcp.json"), JSON.stringify({ mcpServers: { probe: { command: process.execPath, args: [script, script], exposure: "direct" } } }));
		const manager = SessionManager.create(cwd);
		const runtime = await openWorkspaceSession(manager, {
			trust: new Map([[cwd, true]]), selectTrust: ui.select, remote: undefined, signal: new AbortController().signal,
			event: { type: "session_start", reason: "startup" }, cachedScope: undefined, title: {},
			...(mode === "preset" && { profilePrompt: "---\nname: scout\n---\nprofile-role" }),
			mcp: { ui, changed() {}, openConfig() {}, openUrl() {} }, onModels() {},
			presentation: { ui, parentApproval: undefined, tools: [] }, selection: { model: mode === "preset" ? "fixture/test:high" : "fixture/test", thinkingLevel: "low" },
		});
		try {
			const { session } = runtime;
			await session.start();
			expect(session.thinkingLevel).toBe(mode === "preset" ? "high" : "low");
			expect(session.loadout.getToolDefinition("subagent")).toBeUndefined();
			expect(session.tools.commands.some(c => c.name === "agents")).toBe(false);
			await session.prompt("Task: inspect");
		} finally { await runtime.dispose(); }
		const request = server.requests[0];
		expect(request?.tools ?? []).toEqual([]);
		const content = JSON.stringify(request?.messages);
		expect(content).toContain("project-rules");
		expect(content).toContain(mode === "preset" ? "profile-role" : "project-role");
		expect(content).not.toContain(mode === "preset" ? "project-role" : "profile-role");
		const file = manager.getSessionFile();
		if (!file) throw new Error("子会话未保存");
		expect(await readFile(file, "utf8")).toContain("Task: inspect");
	} finally { await server.close(); }
});
