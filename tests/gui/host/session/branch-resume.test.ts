import { writeConfigs } from "../../../helpers/configs.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { GuiHost } from "../../../../src/gui/host/host.ts";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import type { GuiHostEvent } from "../../../../src/gui/shared/protocol/events.ts";
import { startModelServer } from "../../../helpers/model-server.ts";
import { expectedBranchRequests, expectedBranchPrompt } from "../../../fixtures/pi-migration/requests.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";
import { dispatchCurrent } from "../current-session.ts";
import { ProjectTrustStore } from "../../../../src/harness/workspace/trust/store.ts";
import { readDialogs, readSnapshot } from "../read-snapshot.ts";

const temp = useTempDir("opi-gui-resume-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE", "PI_CACHE_RETENTION", "PI_SUBAGENT_CHILD");
afterEach(() => vi.useRealTimers());

it.each(["patch", "flat"])("GUI 从旧分支用 %s 调用 read，重启后按原身份续聊", async model => {
	vi.setSystemTime(new Date(2026, 0, 2, 12));
	setTestHome(temp.path);
	process.env.PI_CACHE_RETENTION = "long";
	delete process.env.PI_SUBAGENT_CHILD;
	const agentDir = path.join(temp.path, "agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.PI_OFFLINE = "1";
	const cwd = path.join(temp.path, "work");
	await mkdir(path.join(cwd, ".pi"), { recursive: true });
	await writeFile(path.join(cwd, ".pi/SYSTEM.md"), "TRUSTED_ONLY");
	await writeFile(path.join(cwd, ".pi/APPEND_SYSTEM.md"), "PROJECT_APPEND_ONLY");
	await writeConfigs(path.join(cwd, ".pi"), {
		resources: { default_project_trust: "always" },
		session: { images: { block_images: true } },
	});
	await writeFile(path.join(cwd, "AGENTS.md"), "PROJECT_ALPHA");
	await mkdir(path.join(agentDir, "configs"), { recursive: true });
	await writeFile(path.join(agentDir, "APPEND_SYSTEM.md"), "PERSONAL_APPEND");
	await mkdir(path.join(agentDir, "prompts"));
	await mkdir(path.join(cwd, ".pi/prompts"));
	await writeFile(path.join(agentDir, "prompts/branch-read.md"), "PERSONAL_TEMPLATE $1");
	await writeFile(path.join(cwd, ".pi/prompts/branch-read.md"), "UNTRUSTED_TEMPLATE");
	await writeFile(path.join(cwd, "input.txt"), "BRANCH_READ_RESULT\n");
	const file = path.join(temp.path, "old.jsonl");
	const fixture = await readFile(new URL("../../../fixtures/pi-migration/tree.jsonl", import.meta.url), "utf8");
	const original = fixture.replace('"/fixture/workspace"', JSON.stringify(cwd));
	await writeFile(file, original);
	const credentials = (key: string) => writeFile(path.join(agentDir, "auth.json"), JSON.stringify({ fixture: { type: "api_key", key } }));
	await credentials("stored-first");
	const authorization: (string | undefined)[] = [];
	const release = Promise.withResolvers<void>();
	const server = await startModelServer(async (_, headers) => {
		authorization.push(headers.authorization);
		if (server.requests.length === 1) await release.promise;
		return server.requests.length === 1 ? { tool: "read", args: { path: "input.txt" } } : { text: "done" };
	});
	let gui = new GuiHost();
	try {
		await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions", apiKey: "fixture", baseUrl: server.url,
			extraBody: { fixture_option: "shared", fixture_drop: true }, dropParams: ["fixture_drop"],
			models: ["patch", "flat"].map(id => ({ id, compat: { supportsMidConvoSystemMessages: id === "patch", supportsMidConvoToolAdditions: id === "patch" } })) } } }));
		await writeConfigs(agentDir, {
			resources: { default_project_trust: "never" },
			model: { default_provider: "fixture", default_model: model === "patch" ? "flat" : "patch" },
			tools: { default_tools: ["read"] },
			session: { compaction: { enabled: false } },
		});
		for (const name of ["auto-title", "discord-presence"]) await writeFile(path.join(agentDir, "configs", `${name}.jsonc`), '{"enabled":false}');
		const open = async () => {
			const client = gui.createClient();
			await gui.start(cwd);
			await client.dispatch({ action: "openSession", path: file }, null);
			expect(client.selected?.file).toBe(file);
			return client;
		};
		let client = await open();
		const providers = readSnapshot(client).providers.map(p => p.id);
		expect(providers).not.toContain("google-ai-ultra");
		expect(providers).toEqual(expect.arrayContaining(["google", "google-vertex", "fixture"]));
		expect(readSnapshot(client)).toMatchObject({ sessionId: "old-session", model: { id: "flat" }, modelTools: [], settings: { blockImages: false } });
		await dispatchCurrent(client, { action: "navigate", entryId: "edited", summarize: false });
		await dispatchCurrent(client, { action: "model", provider: "fixture", id: model });
		await dispatchCurrent(client, { action: "toolPreset", preset: "no-tools" });
		await dispatchCurrent(client, { action: "tool", name: "read", enabled: true });
		const events: GuiHostEvent[] = [];
		client.subscribe(event => events.push(event));
		const send = (text: string) => dispatchCurrent(client, { action: "prompt", text, images: [], files: [], behavior: "followUp" });
		const shownPrompt = async () => {
			const from = events.length;
			await dispatchCurrent(client, { action: "view", view: "system" });
			const panel = events.slice(from).find(e => e.type === "panel")?.panel;
			return panel?.kind === "system" ? panel.text : undefined;
		};
		expect(await shownPrompt()).toBe("SYSTEM_ALPHA");
		expect(server.requests).toHaveLength(0);
		const sending = send('/branch-read "read the file"');
		const expectedPrompt = expectedBranchPrompt(model, cwd.replaceAll("\\", "/"));
		try {
			await expect.poll(() => server.requests.length).toBe(1);
			expect(await shownPrompt()).toBe(expectedPrompt);
		} finally { release.resolve(); await sending; }
		expect(await shownPrompt()).toBe(expectedPrompt);
		expect(server.requests[0]?.messages.at(-1)).toMatchObject({ role: "user", content: [{ type: "text", text: "PERSONAL_TEMPLATE read the file" }] });
		expect(server.requests.map(r => [r.model, r.messages?.at(-1)?.role])).toEqual([[model, "user"], [model, "tool"]]);
		const streams = events.filter(e => e.type === "stream");
		expect(streams.map(e => e.value)).toContainEqual(expect.objectContaining({ role: "assistant", content: [expect.objectContaining({ type: "toolCall", id: "call-1", name: "read" })] }));
		expect(streams.at(-1)).toMatchObject({ sessionId: "old-session", value: { content: [{ type: "text", text: "done" }] } });
		expect(server.requests[1]?.messages.findLast(m => m.role === "tool")).toMatchObject({ tool_call_id: "call-1", content: expect.stringContaining("BRANCH_READ_RESULT") });
		const completed = readSnapshot(client);
		expect(completed).toMatchObject({ liveTools: [], streamingMessage: null });
		expect(completed.messages.at(-1)).toMatchObject({ role: "assistant", content: [{ type: "text", text: "done" }] });
		const prefix = await readFile(file, "utf8");
		expect(prefix.startsWith(original)).toBe(true);
		await gui.dispose();
		await credentials("stored-next");
		gui = new GuiHost();
		client = await open();
		const restored = readSnapshot(client);
		expect(restored).toMatchObject({ sessionId: "old-session", model: { id: model, provider: "fixture" }, modelTools: ["read"] });
		expect(JSON.stringify(restored.entries.find(e => e.id === "result"))).toContain("SCRIPT_OUTPUT");
		expect(JSON.stringify(restored.entries.find(e => e.id === "question"))).toContain("RAW_QUESTION");
		await send("continue");
		await writeFile(path.join(cwd, "AGENTS.md"), "PROJECT_BETA");
		const session = client.selected?.execution?.runtime.session;
		if (!session) throw new Error("缺少已恢复的会话");
		const ending = Promise.withResolvers<void>(), releaseEnd = Promise.withResolvers<void>();
		session.agent.subscribe(async event => {
			if (event.type === "agent_end") { ending.resolve(); await releaseEnd.promise; }
		});
		const continued = send("updated instructions");
		await Promise.race([ending.promise, continued.then(() => { throw new Error("缺少 agent_end"); })]);
		let closed = false;
		const closing = gui.dispose().then(() => { closed = true; });
		try {
			await new Promise(resolve => setImmediate(resolve));
			expect(closed).toBe(false);
		} finally { releaseEnd.resolve(); await Promise.all([continued, closing]); }
		expect(authorization).toEqual(["Bearer stored-first", "Bearer stored-first", "Bearer stored-next", "Bearer stored-next"]);
		expect(server.requests).toEqual(expectedBranchRequests(model, cwd.replaceAll("\\", "/")));
		expect((await readFile(file, "utf8")).startsWith(prefix)).toBe(true);
		const branch = SessionManager.open(file).getBranch();
		expect(branch.map(entry => entry.id)).toContain("edited");
		expect(branch.map(entry => entry.id)).not.toContain("restored");
		expect(branch.filter(entry => entry.type === "message").slice(-2).map(entry => entry.message)).toMatchObject([
			{ role: "user", content: [{ type: "text", text: "updated instructions" }] },
			{ role: "assistant", content: [{ type: "text", text: "done" }] },
		]);
	} finally { await gui.dispose(); await server.close(); }
});

it.each(["拒绝", "关闭"])("启动信任请求对后来连接的客户端可见，%s不授予信任也不重复创建首会话", async choice => {
	setTestHome(temp.path);
	process.env.PI_OFFLINE = "1";
	const gui = new GuiHost();
	const initial = path.join(temp.path, "trust-start");
	const agentDir = path.join(temp.path, ".pi", "agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	await mkdir(agentDir, { recursive: true });
	await mkdir(path.join(initial, ".pi"), { recursive: true });
	await writeFile(path.join(initial, ".pi", "SYSTEM.md"), "TRUSTED_ONLY");
	await writeFile(path.join(initial, "AGENTS.md"), "STARTUP_INSTRUCTIONS");
	await writeConfigs(agentDir, { resources: { default_project_trust: "ask" } });
	try {
		const starting = Promise.all([gui.start(initial), gui.start(initial)]);
		await expect.poll(() => gui.initial?.activity.state).toBe("waiting");
		const client = gui.createClient();
		await expect.poll(() => readDialogs(client)[0]?.title).toBe(`信任项目：${initial}`);
		expect(gui.sessions.size).toBe(1);
		if (choice === "关闭") {
			await gui.dispose();
			await starting;
			expect(gui.workspaceRoot).toBe("");
			expect(gui.sessions.size).toBe(0);
			expect(new ProjectTrustStore(agentDir).get(initial)).toBeNull();
		} else {
			const dialog = readDialogs(client)[0];
			if (!dialog) throw new Error("缺少信任对话框");
			await dispatchCurrent(client, { action: "dialog", id: dialog.id, value: "不信任项目" });
			await starting;
			expect(client.selected).toBe(gui.initial);
			expect(new ProjectTrustStore(agentDir).get(initial)).toBe(false);
			expect(readSnapshot(client).cwd).toBe(initial);
			const events: GuiHostEvent[] = [];
			client.subscribe(event => events.push(event));
			await dispatchCurrent(client, { action: "view", view: "system" });
			const panel = events.find(event => event.type === "panel")?.panel;
			expect(panel).toMatchObject({ kind: "system", text: expect.stringContaining("STARTUP_INSTRUCTIONS") });
			expect(panel).not.toMatchObject({ text: expect.stringContaining("TRUSTED_ONLY") });
		}
	} finally { await gui.dispose(); }
});
