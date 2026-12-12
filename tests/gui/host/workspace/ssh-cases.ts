import { readDialogs, readSnapshot } from "../read-snapshot.ts";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { getAgentDir } from "../../../../src/harness/platform/storage/agent-paths.ts";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { expect, it, vi } from "vitest";
import * as ssh from "../../../../src/harness/workspace/remote/workspace.ts";
import { prepareRemoteSessionDir } from "../../../../src/harness/workspace/remote/session-state/directory.ts";
import { prompt, storeSession } from "../../helpers/session-fixture.ts";
import { assistant, call, result } from "../../helpers/transcript-fixtures.ts";
import type { GuiHostEvent } from "../../../../src/gui/shared/protocol/events.ts";
import { startTestSshd } from "../../../helpers/sshd.ts";
import type { GuiClient } from "../../../../src/gui/host/client.ts";
import { fileResourceResponse } from "../../../../src/gui/host/workspace/file-resource.ts";
import { readSessionIndex } from "../../../../src/gui/host/catalog/session-index.ts";
import { dispatchCurrent, queryCurrent } from "../current-session.ts";

export function sshWorkspaceTests(context: () => { host: GuiClient; cwd: string }) {
	it("SSH 离线时仍可查看历史附件和改名，但不能发送命令或预览远端文件", async () => {
		const { host } = context();
		const dir = await prepareRemoteSessionDir(getAgentDir(), { protocol: "ssh", authority: "fixture", path: "/offline" });
		const manager = SessionManager.create(dir, dir);
		const childDir = path.join(getAgentDir(), "subagent-runs", "ssh-workspaces", "fixture", "--offline--");
		const child = SessionManager.open(path.join(childDir, "saved-run.jsonl"), childDir, dir);
		child.appendMessage({ role: "user", content: "离线子任务", timestamp: 98 });
		manager.appendMessage({ role: "user", timestamp: 99, content: [{ type: "text", text: "之前的问题" }, { type: "image", mimeType: "image/png", data: "YWJj" }] });
		manager.appendMessage(assistant([call]));
		const content = [{ type: "text" as const, text: "保存在宿主的结果\n".repeat(9000) }];
		manager.appendMessage({ ...result, content });
		const file = manager.getSessionFile();
		const events: GuiHostEvent[] = [];
		const unsubscribe = host.subscribe(event => events.push(event));
		const connect = vi.spyOn(ssh, "openRemoteWorkspace").mockRejectedValue(new Error("测试主机不可达"));
		const location = "ssh://fixture/offline";
		try {
			await dispatchCurrent(host, { action: "workspace", path: location });
			const history = events.findLast(event => event.type === "offlineHistory")?.value;
			expect(history).toMatchObject({ sessionId: manager.getSessionId(), connectionError: "测试主机不可达" });
			await expect(queryCurrent(host, { query: "subagentTranscript", runId: "saved-run", offset: 0 })).resolves.toMatchObject({
				messages: [{ role: "user", content: "离线子任务" }], live: false,
			});
			const messages = history?.entries.flatMap(entry => entry.messages);
			const user = messages?.find(message => message.role === "user");
			const image = Array.isArray(user?.content) && user.content.find(block => block.type === "image");
			const output = messages?.find(message => message.role === "toolResult")?.output;
			if (!image || !output?.fullId) throw new Error("缺少已保存的历史附件");
			await expect(queryCurrent(host, { query: "image", id: image.imageId })).resolves.toBe("YWJj");
			expect(await queryCurrent(host, { query: "toolOutput", id: output.fullId })).toMatchObject({ content });
			await expect(dispatchCurrent(host, { action: "prompt", text: "!pwd", images: [], files: [], behavior: "followUp" })).rejects.toThrow("只读");
			await expect(host.query({ query: "previewFile", cwd: location, path: "input.txt" }, null)).rejects.toThrow("只读");
			await dispatchCurrent(host, { action: "rename", name: "离线改名" });
			expect(SessionManager.open(file).getSessionName()).toBe("离线改名");
			expect(events.findLast(event => event.type === "offlineHistory")?.value.name).toBe("离线改名");
			await host.dispatch({ action: "observe", visible: false }, null);
			if (!host.selected) throw new Error("缺少离线会话");
			await host.selected.release();
			expect(host.selected.offline).toBeUndefined();
			await expect(queryCurrent(host, { query: "subagentTranscript", runId: "saved-run", offset: 0 })).resolves.toMatchObject({
				messages: [{ role: "user", content: "离线子任务" }], live: false,
			});
			expect(connect).toHaveBeenCalledTimes(1);
		} finally { unsubscribe(); connect.mockRestore(); }
	});

	it("删除当前离线历史后，不回滚到已注销的会话", async () => {
		const { host, cwd } = context();
		const dir = await prepareRemoteSessionDir(getAgentDir(), { protocol: "ssh", authority: "fixture", path: "/offline" });
		const file = path.join(dir, "offline.jsonl");
		await writeFile(file, JSON.stringify({ type: "session", version: 3, id: "offline", timestamp: new Date().toISOString(), cwd: dir }) + "\n");
		const connect = vi.spyOn(ssh, "openRemoteWorkspace").mockRejectedValue(new Error("主机不可达"));
		try {
			await host.dispatch({ action: "openSession", path: file }, null);
			await host.dispatch({ action: "deleteSession", path: file }, null);
			await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
			expect(host.selected).toBeUndefined();
			await dispatchCurrent(host, { action: "workspace", path: cwd });
			expect(readSnapshot(host).cwd).toBe(cwd);
		} finally { connect.mockRestore(); }
	});

	it("JSONL 导入保留原 SSH 工作区，原目录缺失时也可以回退到当前 SSH 工作区", async () => {
		const { host, cwd } = context();
		const dir = await prepareRemoteSessionDir(getAgentDir(), { protocol: "ssh", authority: "fixture", path: "/archive" });
		const connect = vi.spyOn(ssh, "openRemoteWorkspace").mockRejectedValue(new Error("主机不可达"));
		try {
			for (const original of [dir, path.join(cwd, "missing")]) {
				const header = { type: "session", version: 3, id: "source", timestamp: new Date().toISOString(), cwd: original };
				await dispatchCurrent(host, { action: "import", content: JSON.stringify(header) });
				expect(host.selected?.cwd).toBe("ssh://fixture/archive");
				expect(host.selected?.sdkCwd).toBe(dir);
				expect(host.selected?.offline).toBeDefined();
			}
		} finally { connect.mockRestore(); }
	});

	it("本地历史目录中的 SSH 会话副本不会列为本机项目", async () => {
		const { host } = context();
		const local = host.selected;
		if (!local) throw new Error("缺少本机会话");
		const dir = await prepareRemoteSessionDir(getAgentDir(), { protocol: "ssh", authority: "fixture", path: "/archive" });
		const copy = path.join(path.dirname(local.file), "copied.jsonl");
		await mkdir(path.dirname(copy), { recursive: true });
		await writeFile(copy, JSON.stringify({ type: "session", version: 3, id: "copied", timestamp: new Date().toISOString(), cwd: dir }) + "\n");
		expect((await readSessionIndex()).files.map(entry => entry.path)).not.toContain(copy);
		await expect(host.dispatch({ action: "openSession", path: copy }, null)).rejects.toThrow("工作区不匹配");
		expect(host.selected).toBe(local);
	});

	it.runIf(process.env.OPI_TEST_SSHD === "1")("SSH 项目新增模板后重载才询问信任，拒绝后新会话不加载模板", async () => {
		const { host } = context();
		const sshd = await startTestSshd();
		try {
			const profile = getAgentDir();
			const root = path.join(profile, "remote-project");
			await mkdir(root);
			await writeFile(path.join(root, "AGENTS.md"), "Project instructions");
			const settingsFile = path.join(profile, "configs/resources.jsonc");
			const settings = JSON.parse(await readFile(settingsFile, "utf8"));
			await writeFile(settingsFile, JSON.stringify({ ...settings, default_project_trust: "ask" }));
			await dispatchCurrent(host, { action: "workspace", path: `ssh://fixture${root}` });
			expect(readDialogs(host)).toEqual([]);

			const prompts = path.join(root, ".pi/prompts");
			await mkdir(prompts, { recursive: true });
			await writeFile(path.join(prompts, "project-check.md"), "Check the project");
			const opening = dispatchCurrent(host, { action: "reload" });
			await expect.poll(() => readDialogs(host)[0]?.title).toBe(`信任项目：fixture:${root}`);
			const dialog = readDialogs(host)[0];
			if (!dialog) throw new Error("缺少项目信任确认");
			await dispatchCurrent(host, { action: "dialog", id: dialog.id, value: "不信任项目" });
			await opening;
			await dispatchCurrent(host, { action: "new" });
			expect(readSnapshot(host).commands.map(command => command.name)).not.toContain("project-check");
			expect(readSnapshot(host).toolDefaultsChanged).toBeNull();
		} finally { try { await host.host.dispose(); } finally { await sshd.dispose(); } }
	});

	it.runIf(process.env.OPI_TEST_SSHD === "1")("SSH 续聊从远端读取项目模板和技能，不扫描宿主会话目录", async () => {
		const { host } = context();
		const sshd = await startTestSshd();
		try {
			const { root } = sshd, agentDir = getAgentDir();
			const state = await prepareRemoteSessionDir(agentDir, { protocol: "ssh", authority: "fixture", path: root });
			for (const [dir, label] of [[root, "REMOTE"], [state, "HOST"]] as const) {
				await mkdir(path.join(dir, ".pi/prompts"), { recursive: true });
				await mkdir(path.join(dir, ".pi/skills", label.toLowerCase()), { recursive: true });
				await writeFile(path.join(dir, ".pi/prompts/review.md"), `${label} $1`);
				await writeFile(path.join(dir, ".pi/skills", label.toLowerCase(), "SKILL.md"), `---\nname: ${label.toLowerCase()}\ndescription: ${label} skill\n---\n${label} BODY`);
			}
			await mkdir(path.join(agentDir, "skills"), { recursive: true });
			await writeFile(path.join(agentDir, "skills/remote.md"), "---\nname: remote\ndescription: Personal skill\n---\nLOCAL BODY");
			const settingsFile = path.join(agentDir, "configs/resources.jsonc");
			const settings = JSON.parse(await readFile(settingsFile, "utf8"));
			await writeFile(settingsFile, JSON.stringify({ ...settings, default_project_trust: "always" }));
			await writeFile(path.join(agentDir, "configs/tools.jsonc"), '{"default_tools":[]}');
			await dispatchCurrent(host, { action: "workspace", path: `ssh://fixture${root}` });
			const commands = readSnapshot(host).commands;
			expect(commands).toContainEqual({ name: "skill:remote", description: "REMOTE skill", origin: `远端项目 · ${path.join(root, ".pi/skills/remote/SKILL.md")}` });
			expect(commands).toContainEqual({ name: "review", description: "REMOTE $1", origin: `远端项目 · ${path.join(root, ".pi/prompts/review.md")}` });
			expect(commands.some(c => c.name === "skill:host")).toBe(false);
			await dispatchCurrent(host, prompt("/skill:remote"));
			expect(readSnapshot(host).messages.at(-1)).toMatchObject({ role: "custom", view: "skill", content: expect.stringContaining("REMOTE BODY") });
			await dispatchCurrent(host, { action: "toolPreset", preset: "no-tools" });
			await dispatchCurrent(host, prompt('/review "two words"'));
			expect(readSnapshot(host).messages.findLast(m => m.role === "user")).toMatchObject({ content: [{ type: "text", text: "REMOTE two words" }] });
		} finally { try { await host.host.dispose(); } finally { await sshd.dispose(); } }
	});

	it.runIf(process.env.OPI_TEST_SSHD === "1")("SSH 保存到远端项目，新会话使用项目默认值，续聊保留分支选择", async () => {
		const { host } = context();
		const sshd = await startTestSshd();
		const remote = host.host.createClient();
		const file = path.join(getAgentDir(), "configs/tools.jsonc");
		const settings = JSON.parse(await readFile(file, "utf8"));
		await writeFile(path.join(getAgentDir(), "configs/resources.jsonc"), '{"default_project_trust":"always"}');
		const original = JSON.stringify({ ...settings, default_tools: ["read", "-tool_search"] });
		const defaults = ["bash", "edit", "find", "grep", "read", "skill", "webfetch", "websearch", "write"];
		try {
			await writeFile(file, original);
			await dispatchCurrent(host, { action: "new" });
			await dispatchCurrent(remote, { action: "workspace", path: `ssh://fixture${sshd.root}` });
			expect(readSnapshot(host).modelTools).toEqual(["read"]);
			expect(readSnapshot(remote).modelTools.toSorted()).toEqual(defaults);
			await dispatchCurrent(remote, { action: "tool", name: "edit", enabled: false });
			expect(readSnapshot(remote).toolDefaultsChanged).toBe(true);
			await dispatchCurrent(remote, { action: "persistTools" });
			expect(readSnapshot(remote).toolDefaultsChanged).toBe(false);
			const selected = defaults.filter(name => name !== "edit");
			const projectFile = path.join(sshd.root, ".pi/configs/tools.jsonc");
			expect(JSON.parse(await readFile(projectFile, "utf8")).default_tools.toSorted()).toEqual(selected.map(name => name === "bash" ? "$shell" : name));
			await dispatchCurrent(remote, { action: "tool", name: "websearch", enabled: false });
			expect(await readFile(file, "utf8")).toBe(original);
			await dispatchCurrent(remote, { action: "reload" });
			const branch = selected.filter(name => name !== "websearch");
			expect(readSnapshot(remote).modelTools.toSorted()).toEqual(branch);
			await writeFile(path.join(sshd.root, "input.txt"), "remote marker\n");
			await dispatchCurrent(remote, { action: "prompt", text: "Copy input", images: [], files: [], behavior: "followUp" });
			const sessionFile = remote.selected?.file;
			if (!sessionFile) throw new Error("缺少 SSH 会话文件");
			await dispatchCurrent(remote, { action: "new" });
			expect(readSnapshot(remote).modelTools.toSorted()).toEqual(selected);
			await remote.dispatch({ action: "openSession", path: sessionFile }, null);
			expect(readSnapshot(remote).modelTools.toSorted()).toEqual(branch);
			expect(readSnapshot(remote).toolDefaultsChanged).toBe(true);
		} finally { try { await host.host.dispose(); } finally { await sshd.dispose(); } }
	});

	it.runIf(process.env.OPI_TEST_SSHD === "1")("复制会话到 SSH 目录后释放临时连接，保留当前会话", async () => {
		const { host, cwd } = context();
		const sshd = await startTestSshd();
		const location = `ssh://fixture${sshd.root}`;
		const connect = vi.spyOn(ssh, "openRemoteWorkspace");
		try {
			const file = await storeSession({ cwd, agentDir: getAgentDir(), provider: "gui-fixture" });
			await host.dispatch({ action: "openSession", path: file }, null);
			const source = host.selected;
			await dispatchCurrent(host, { action: "restoreSession", path: location });
			const temporary = await connect.mock.results[0]?.value;
			expect(temporary?.disconnected()).toBe(true);
			expect(host.selected).toBe(source);
			expect((await readSessionIndex([location])).sessions).toHaveLength(1);
		} finally { connect.mockRestore(); try { await host.host.dispose(); } finally { await sshd.dispose(); } }
	});

	it.runIf(process.env.OPI_TEST_SSHD === "1")("SSH 工作区与本机会话隔离执行，可恢复会话，工作台读取远端文件", async () => {
		const { host, cwd } = context();
		const sshd = await startTestSshd();
		const remote = host.host.createClient();
		const location = `ssh://fixture${sshd.root}`;
		try {
			await writeFile(path.join(sshd.root, "input.txt"), "remote marker\n");
			await dispatchCurrent(remote, { action: "workspace", path: `ssh://fixture:${path.relative(sshd.dir, sshd.root)}` });
			expect(readSnapshot(remote).cwd).toBe(location);
			expect(readSnapshot(host).cwd).toBe(cwd);
			await Promise.all([dispatchCurrent(remote, prompt("!pwd; cat input.txt")), dispatchCurrent(host, prompt("!pwd; cat input.txt"))]);
			expect(readSnapshot(remote).messages.at(-1)).toMatchObject({ role: "bashExecution", output: `${sshd.root}\nremote marker\n` });
			expect(readSnapshot(host).messages.at(-1)).toMatchObject({ role: "bashExecution", output: `${cwd}\ninput\n` });
			await writeFile(path.join(getAgentDir(), "configs", "approval-gate.jsonc"),
				'{"tools":{"write":{"default_action":"ask"}}}');
			const task = dispatchCurrent(remote, prompt("Read input, write output"));
			await expect.poll(() => readDialogs(remote)[0]).toMatchObject({ kind: "toolApproval", approval: { cwd: `SSH fixture:${sshd.root}` } });
			const [dialog] = readDialogs(remote);
			if (!dialog) throw new Error("缺少远端写入审批");
			await dispatchCurrent(remote, { action: "dialog", id: dialog.id, value: "Allow once" });
			await task;
			expect(JSON.stringify(readSnapshot(remote).messages.filter(m => m.role === "toolResult" && m.toolName === "read"))).toContain("remote marker");
			expect(await readFile(path.join(sshd.root, "output.txt"), "utf8")).toBe("GUI SDK result\n");
			await expect(readFile(path.join(cwd, "output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
			const file = remote.selected?.file;
			if (!file) throw new Error("缺少 SSH 会话文件");
			expect(SessionManager.open(file).getCwd()).toBe(path.dirname(file));
			expect((await readSessionIndex([location])).sessions).toEqual([expect.objectContaining({ cwd: location, path: file })]);
			const id = readSnapshot(remote).sessionId;
			await dispatchCurrent(remote, { action: "new" });
			await remote.dispatch({ action: "openSession", path: file }, null);
			expect(readSnapshot(remote)).toMatchObject({ cwd: location, sessionId: id });
			expect(JSON.stringify(readSnapshot(remote).messages)).toContain("remote marker");
			expect(await queryCurrent(remote, { query: "files", prefix: "out" })).toEqual(["output.txt"]);
			for (const name of ['quoted".txt', `quoted'".txt`]) await writeFile(path.join(sshd.root, name), "");
			expect(await queryCurrent(remote, { query: "files", prefix: "quoted" })).toEqual(['quoted".txt']);
			await writeFile(path.join(sshd.root, "remote-lsp"), "", { mode: 0o700 });
			await writeFile(path.join(getAgentDir(), "configs", "lsp.jsonc"), JSON.stringify({ servers: {
				remote: { command: ["./remote-lsp"], languages: { python: "*.py" } },
			} }));
			expect((await remote.query({ query: "lspServers", cwd: location }, null)).servers).toMatchObject([{ transport: { executable: path.posix.join(sshd.root, "remote-lsp") } }]);
			expect(await remote.query({ query: "workspaceGit", cwd: location }, null)).toBeNull();
			await dispatchCurrent(remote, prompt("!git init -q -b main"));
			expect(await remote.query({ query: "workspaceGit", cwd: location }, null)).toMatchObject({ branch: "main", changes: expect.arrayContaining([{ status: "?", path: "input.txt" }]) });
			expect(await remote.query({ query: "previewFile", cwd: location, path: "input.txt" }, null)).toMatchObject({ content: { text: "remote marker\n" }, diffs: [{ title: "未跟踪" }] });
			await symlink(cwd, path.join(sshd.root, "outside"));
			await expect(remote.query({ query: "previewFile", cwd: location, path: "outside/input.txt" }, null)).rejects.toThrow("超出");
			await mkdir(path.join(sshd.root, "docs"));
			expect(await remote.query({ query: "previewFile", cwd: location, path: "docs" }, null)).toMatchObject({ content: { kind: "unavailable" } });
			await writeFile(path.join(sshd.root, "docs", "tracked.txt"), "tracked\n");
			const git = (...args: string[]) => promisify(execFile)("git", args, { cwd: sshd.root });
			await git("add", "docs");
			await git("-c", "user.name=GUI Test", "-c", "user.email=gui@example.invalid", "commit", "--no-gpg-sign", "-m", "Track docs");
			await rm(path.join(sshd.root, "docs"), { recursive: true });
			const deleted = { query: "previewFile", cwd: location, path: "docs/tracked.txt" } as const;
			await expect(queryCurrent(remote, deleted)).resolves.toMatchObject({ content: { kind: "deleted" }, diffs: [{ title: "未暂存" }] });
			await symlink(cwd, path.join(sshd.root, "docs"));
			await expect(queryCurrent(remote, deleted)).rejects.toThrow("超出");
			await copyFile("tests/harness/tools/files/fixtures/read/two-page.pdf", path.join(sshd.root, "test.pdf"));
			const link = path.join(sshd.root, "linked.pdf");
			await symlink("test.pdf", link);
			const { content } = await remote.query({ query: "previewFile", cwd: location, path: "linked.pdf" }, null);
			if (content.kind !== "pdf") throw new Error("缺少 PDF 资源");
			const url = new URL(content.url, "http://localhost");
			const token = url.searchParams.get("token") ?? "";
			const read = (position: number, length: number, signal: AbortSignal) => remote.readResourceBlock(token, position, length, signal);
			const serve = async (request: Request) => fileResourceResponse(await remote.openFileResource(token, request.signal), request, read);
			const response = await serve(new Request(url, { headers: { Range: "bytes=0-3" } }));
			expect(response.status).toBe(206);
			expect(await response.text()).toBe("%PDF");
			await writeFile(path.join(sshd.root, "test.pdf"), "changed");
			expect((await serve(new Request(url))).status).toBe(409);
			await expect(read(0, 4, new AbortController().signal)).rejects.toThrow(/changed/i);
			await rm(link);
			await symlink(path.join(cwd, "input.txt"), link);
			await expect(serve(new Request(url))).rejects.toThrow("超出");
			await expect(read(0, 4, new AbortController().signal)).rejects.toThrow("超出");
			await rename(sshd.root, `${sshd.root}-moved`);
			await expect(dispatchCurrent(remote, prompt("!pwd"))).rejects.toThrow("工作目录不存在或不是文件夹");
			await writeFile(sshd.root, "not a directory");
			await expect(dispatchCurrent(remote, prompt("!pwd"))).rejects.toThrow("工作目录不存在或不是文件夹");
		} finally { try { await host.host.dispose(); } finally { await sshd.dispose(); } }
	});
}
