import {
	agentDir, api, askBeforeWrite, cwd, deleteSession, dispatch, events, host, newSession, openSession, query, reload, send,
	setProjectTrust, snapshot, store,
} from "../app-fixture.ts";
import { readDialogs, readSnapshot } from "../read-snapshot.ts";
import path from "node:path";
import { execGit } from "../../helpers/git.ts";
import { copyFile, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { expect, it, vi } from "vitest";
import * as ssh from "../../../src/harness/workspace/remote/workspace.ts";
import { prepareRemoteSessionDir } from "../../../src/harness/workspace/remote/session-state/directory.ts";
import { prompt } from "../../helpers/session-fixture.ts";
import { assistant, call, result } from "../../helpers/transcript-fixtures.ts";
import { startTestSshd } from "../../helpers/sshd.ts";
import { readSessionIndex } from "../../../src/harness/session/history/catalog.ts";
import { bindRequests } from "../../../src/protocol/connection.ts";
import { dispatchCurrent, queryCurrent } from "../current-session.ts";
import { sessionFile, expectMissing } from "../fixtures.ts";

const remoteDirectory = (path: string) => prepareRemoteSessionDir(agentDir, { protocol: "ssh", authority: "fixture", path });

it("SSH 离线时仍可查看历史附件和改名，但不能发送命令或预览远端文件", async () => {
	const dir = await remoteDirectory("/offline");
	const manager = SessionManager.create(dir, dir);
	const childDir = path.join(agentDir, "subagent-runs", "ssh-workspaces", "fixture", "--offline--");
	const child = SessionManager.open(path.join(childDir, "saved-run.jsonl"), childDir, dir);
	child.appendMessage({ role: "user", content: "离线子任务", timestamp: 98 });
	manager.appendMessage({ role: "user", timestamp: 99, content: [{ type: "text", text: "之前的问题" }, { type: "image", mimeType: "image/png", data: "YWJj" }] });
	manager.appendMessage(assistant([call]));
	const content = [{ type: "text" as const, text: "保存在宿主的结果\n".repeat(9000) }];
	manager.appendMessage({ ...result, content });
	const file = manager.getSessionFile();
	const start = events.length;
	using connect = vi.spyOn(ssh, "openRemoteWorkspace").mockRejectedValue(new Error("测试主机不可达"));
	const location = "ssh://fixture/offline";
	await dispatch({ action: "workspace", path: location });
	const history = () => events.slice(start).findLast(event => event.type === "offlineHistory")?.value;
	expect(history()).toMatchObject({ sessionId: manager.getSessionId(), connectionError: "测试主机不可达" });
	const transcript = () => query({ query: "subagentTranscript", runId: "saved-run", offset: 0 });
	const saved = await transcript();
	expect(saved).toMatchObject({ messages: [{ role: "user", content: "离线子任务" }], live: false });
	const messages = history()?.entries.flatMap(entry => entry.messages);
	const user = messages?.find(message => message.role === "user");
	const image = Array.isArray(user?.content) && user.content.find(block => block.type === "image");
	const output = messages?.find(message => message.role === "toolResult")?.output;
	if (!image || !output?.fullId) throw new Error("缺少已保存的历史附件");
	await expect(query({ query: "image", id: image.imageId })).resolves.toBe("YWJj");
	expect(await query({ query: "toolOutput", id: output.fullId })).toMatchObject({ content });
	await expect(send("!pwd")).rejects.toThrow("只读");
	await expect(api.workspace.query({ query: "previewFile", cwd: location, path: "input.txt" })).rejects.toThrow("只读");
	await dispatch({ action: "rename", name: "离线改名" });
	expect(SessionManager.open(file).getSessionName()).toBe("离线改名");
	expect(history()?.name).toBe("离线改名");
	await api.global.dispatch({ action: "observe", visible: false });
	if (!host.selected) throw new Error("缺少离线会话");
	await host.selected.release();
	await api.global.dispatch({ action: "observe", visible: true });
	await expect(transcript()).resolves.toEqual(saved);
	expect(connect).toHaveBeenCalledTimes(1);
});

it("删除当前离线历史后，不回滚到已注销的会话", async () => {
	const dir = await remoteDirectory("/offline");
	const file = path.join(dir, "offline.jsonl");
	await writeFile(file, JSON.stringify({ type: "session", version: 3, id: "offline", timestamp: new Date().toISOString(), cwd: dir }) + "\n");
	using _connect = vi.spyOn(ssh, "openRemoteWorkspace").mockRejectedValue(new Error("主机不可达"));
	await openSession(file);
	await deleteSession(file);
	await expectMissing(file);
	expect(events.findLast(event => event.type === "selected")?.session).toBeNull();
	await api.global.dispatch({ action: "workspace", path: cwd });
	expect(snapshot().cwd).toBe(cwd);
});

it("JSONL 导入保留原 SSH 工作区，原目录缺失时也可以回退到当前 SSH 工作区", async () => {
	const dir = await remoteDirectory("/archive");
	using _connect = vi.spyOn(ssh, "openRemoteWorkspace").mockRejectedValue(new Error("主机不可达"));
	const header = { type: "session", version: 3, id: "source", timestamp: new Date().toISOString(), cwd: dir };
	await dispatch({ action: "import", content: JSON.stringify(header) });
	expect(events.findLast(event => event.type === "selected")?.session?.cwd).toBe("ssh://fixture/archive");
	expect(events.findLast(event => event.type === "offlineHistory")?.value.connectionError).toBe("主机不可达");
	const imported = sessionFile(host);
	const file = path.join(cwd, "archive.jsonl");
	await writeFile(file, JSON.stringify({ ...header, cwd: path.join(cwd, "missing") }));
	await dispatch({ action: "import", path: file });
	expect(sessionFile(host)).not.toBe(imported);
	expect(path.dirname(sessionFile(host))).toBe(dir);
});

it("本地历史目录中的 SSH 会话副本不会列为本机项目", async () => {
	const local = snapshot().sessionId;
	const dir = await remoteDirectory("/archive");
	const copy = path.join(path.dirname(sessionFile(host)), "copied.jsonl");
	await mkdir(path.dirname(copy), { recursive: true });
	await writeFile(copy, JSON.stringify({ type: "session", version: 3, id: "copied", timestamp: new Date().toISOString(), cwd: dir }) + "\n");
	expect((await readSessionIndex()).map(entry => entry.path)).not.toContain(copy);
	await expect(openSession(copy)).rejects.toThrow("工作区不匹配");
	expect(snapshot().sessionId).toBe(local);
});

const sshTest = it.runIf(process.env.OPI_TEST_SSHD === "1");

async function startSshd() {
	const sshd = await startTestSshd();
	return {
		...sshd,
		async [Symbol.asyncDispose]() {
			try { await host.host.dispose(); }
			finally { await sshd.dispose(); }
		},
	};
}

sshTest("SSH 项目新增模板后重载才询问信任，拒绝后新会话不加载模板", async () => {
	await using _sshd = await startSshd();
	const root = path.join(agentDir, "remote-project");
	await mkdir(root);
	await writeFile(path.join(root, "AGENTS.md"), "Project instructions");
	await setProjectTrust("ask");
	await dispatch({ action: "workspace", path: `ssh://fixture${root}` });
	expect(readDialogs(host)).toEqual([]);

	const prompts = path.join(root, ".pi/prompts");
	await mkdir(prompts, { recursive: true });
	await writeFile(path.join(prompts, "project-check.md"), "Check the project");
	const opening = reload();
	await expect.poll(() => readDialogs(host)[0]?.title).toBe(`信任项目：fixture:${root}`);
	const dialog = readDialogs(host)[0];
	if (!dialog) throw new Error("缺少项目信任确认");
	await dispatch({ action: "dialog", id: dialog.id, value: "不信任项目" });
	await opening;
	await newSession();
	expect(snapshot().commands.map(command => command.name)).not.toContain("project-check");
	expect(snapshot().toolDefaultsChanged).toBeNull();
});

sshTest("SSH 续聊从远端读取项目模板和技能，不扫描宿主会话目录", async () => {
	await using sshd = await startSshd();
	const { root } = sshd;
	const state = await remoteDirectory(root);
	for (const [dir, label] of [[root, "REMOTE"], [state, "HOST"]] as const) {
		await mkdir(path.join(dir, ".pi/prompts"), { recursive: true });
		await mkdir(path.join(dir, ".pi/skills", label.toLowerCase()), { recursive: true });
		await writeFile(path.join(dir, ".pi/prompts/review.md"), `${label} $1`);
		await writeFile(path.join(dir, ".pi/skills", label.toLowerCase(), "SKILL.md"), `---\nname: ${label.toLowerCase()}\ndescription: ${label} skill\n---\n${label} BODY`);
	}
	await mkdir(path.join(agentDir, "skills"), { recursive: true });
	await writeFile(path.join(agentDir, "skills/remote.md"), "---\nname: remote\ndescription: Personal skill\n---\nLOCAL BODY");
	await setProjectTrust("always");
	await writeFile(path.join(agentDir, "configs/tools.jsonc"), '{"default_tools":[]}');
	await dispatch({ action: "workspace", path: `ssh://fixture${root}` });
	const commands = snapshot().commands;
	expect(commands).toContainEqual({ name: "skill:remote", description: "REMOTE skill", origin: `远端项目 · ${path.join(root, ".pi/skills/remote/SKILL.md")}` });
	expect(commands).toContainEqual({ name: "review", description: "REMOTE $1", origin: `远端项目 · ${path.join(root, ".pi/prompts/review.md")}` });
	expect(commands.some(c => c.name === "skill:host")).toBe(false);
	await send("/skill:remote");
	expect(snapshot().messages.at(-1)).toMatchObject({ role: "custom", view: "skill", content: expect.stringContaining("REMOTE BODY") });
	await dispatch({ action: "toolPreset", preset: "no-tools" });
	await send('/review "two words"');
	expect(snapshot().messages.findLast(m => m.role === "user")).toMatchObject({ content: [{ type: "text", text: "REMOTE two words" }] });
});

sshTest("SSH 保存到远端项目，新会话使用项目默认值，续聊保留分支选择", async () => {
	await using sshd = await startSshd();
	const remote = host.host.createClient();
	const file = path.join(agentDir, "configs/tools.jsonc");
	const settings = JSON.parse(await readFile(file, "utf8"));
	await writeFile(path.join(agentDir, "configs/resources.jsonc"), '{"default_project_trust":"always"}');
	const original = JSON.stringify({ ...settings, default_tools: ["read"] });
	const defaults = ["bash", "edit", "find", "grep", "read", "skill", "webfetch", "websearch", "write"];
	await writeFile(file, original);
	await newSession();
	await dispatchCurrent(remote, { action: "workspace", path: `ssh://fixture${sshd.root}` });
	expect(snapshot().modelTools).toEqual(["read"]);
	expect(readSnapshot(remote).modelTools.toSorted()).toEqual(defaults);
	await dispatchCurrent(remote, { action: "tool", name: "edit", enabled: false });
	expect(readSnapshot(remote).toolDefaultsChanged).toBe(true);
	await dispatchCurrent(remote, { action: "persistTools" });
	expect(readSnapshot(remote).toolDefaultsChanged).toBe(false);
	const selected = defaults.filter(name => name !== "edit");
	const projectFile = path.join(sshd.root, ".pi/configs/tools.jsonc");
	expect(JSON.parse(await readFile(projectFile, "utf8")).default_tools.toSorted()).toEqual(selected);
	await dispatchCurrent(remote, { action: "tool", name: "websearch", enabled: false });
	expect(await readFile(file, "utf8")).toBe(original);
	await dispatchCurrent(remote, { action: "reload" });
	const branch = selected.filter(name => name !== "websearch");
	expect(readSnapshot(remote).modelTools.toSorted()).toEqual(branch);
	await writeFile(path.join(sshd.root, "input.txt"), "remote marker\n");
	await dispatchCurrent(remote, prompt("Copy input"));
	const saved = sessionFile(remote);
	await dispatchCurrent(remote, { action: "new" });
	expect(readSnapshot(remote).modelTools.toSorted()).toEqual(selected);
	await bindRequests(remote).global.dispatch({ action: "openSession", path: saved });
	expect(readSnapshot(remote).modelTools.toSorted()).toEqual(branch);
	expect(readSnapshot(remote).toolDefaultsChanged).toBe(true);
});

sshTest("复制会话到 SSH 目录后释放临时连接，保留当前会话", async () => {
	await using sshd = await startSshd();
	const location = `ssh://fixture${sshd.root}`;
	using connect = vi.spyOn(ssh, "openRemoteWorkspace");
	const file = await store();
	await openSession(file);
	await dispatch({ action: "restoreSession", path: location });
	const temporary = await connect.mock.results[0]?.value;
	expect(temporary?.disconnected()).toBe(true);
	expect(sessionFile(host)).toBe(file);
	expect((await readSessionIndex([location])).filter(entry => entry.summary)).toHaveLength(1);
});

sshTest("SSH 工作区与本机会话隔离执行，可恢复会话，读取远端文件", async () => {
	await using sshd = await startSshd();
	const remote = host.host.createClient();
	const location = `ssh://fixture${sshd.root}`;
	await writeFile(path.join(sshd.root, "input.txt"), "remote marker\n");
	await dispatchCurrent(remote, { action: "workspace", path: `ssh://fixture:${path.relative(sshd.dir, sshd.root)}` });
	expect(readSnapshot(remote).cwd).toBe(location);
	expect(snapshot().cwd).toBe(cwd);
	await Promise.all([dispatchCurrent(remote, prompt("!pwd; cat input.txt")), send("!pwd; cat input.txt")]);
	expect(readSnapshot(remote).messages.at(-1)).toMatchObject({ role: "bashExecution", output: `${sshd.root}\nremote marker\n` });
	expect(snapshot().messages.at(-1)).toMatchObject({ role: "bashExecution", output: `${cwd}\ninput\n` });
	await askBeforeWrite();
	const task = dispatchCurrent(remote, prompt("Read input, write output"));
	await expect.poll(() => readDialogs(remote)[0]).toMatchObject({ kind: "toolApproval", approval: { cwd: `SSH fixture:${sshd.root}` } });
	const [dialog] = readDialogs(remote);
	if (!dialog) throw new Error("缺少远端写入审批");
	await dispatchCurrent(remote, { action: "dialog", id: dialog.id, value: "Allow once" });
	await task;
	expect(JSON.stringify(readSnapshot(remote).messages.filter(m => m.role === "toolResult" && m.toolName === "read"))).toContain("remote marker");
	expect(await readFile(path.join(sshd.root, "output.txt"), "utf8")).toBe("GUI SDK result\n");
	await expectMissing(path.join(cwd, "output.txt"));
	const file = sessionFile(remote);
	expect(SessionManager.open(file).getCwd()).toBe(path.dirname(file));
	expect((await readSessionIndex([location])).filter(entry => entry.summary)).toEqual([expect.objectContaining({ cwd: location, path: file })]);
	const id = readSnapshot(remote).sessionId;
	await dispatchCurrent(remote, { action: "new" });
	const { global, workspace } = bindRequests(remote);
	await global.dispatch({ action: "openSession", path: file });
	expect(readSnapshot(remote)).toMatchObject({ cwd: location, sessionId: id });
	expect(JSON.stringify(readSnapshot(remote).messages)).toContain("remote marker");
	expect(await queryCurrent(remote, { query: "files", prefix: "out" })).toEqual([{ label: "output.txt", value: "output.txt" }]);
	for (const name of ['quoted".txt', `quoted'".txt`]) await writeFile(path.join(sshd.root, name), "");
	expect(await queryCurrent(remote, { query: "files", prefix: "quoted" })).toEqual([{ label: 'quoted".txt', value: 'quoted".txt' }]);
	await writeFile(path.join(sshd.root, "remote-lsp"), "", { mode: 0o700 });
	await writeFile(path.join(agentDir, "configs", "lsp.jsonc"), JSON.stringify({ servers: {
		remote: { command: ["./remote-lsp"], languages: { python: "*.py" } },
	} }));
	expect((await workspace.query({ query: "lspServers", cwd: location })).servers).toMatchObject([{ transport: { executable: path.posix.join(sshd.root, "remote-lsp") } }]);
	expect(await workspace.query({ query: "workspaceGit", cwd: location })).toBeNull();
	await dispatchCurrent(remote, prompt("!git init -q -b main"));
	expect(await workspace.query({ query: "workspaceGit", cwd: location })).toMatchObject({ branch: "main", changes: expect.arrayContaining([{ status: "?", path: "input.txt" }]) });
	expect(await workspace.query({ query: "previewFile", cwd: location, path: "input.txt" })).toMatchObject({ content: { text: "remote marker\n" }, diffs: [{ title: "未跟踪" }] });
	await symlink(cwd, path.join(sshd.root, "outside"));
	await expect(workspace.query({ query: "previewFile", cwd: location, path: "outside/input.txt" })).rejects.toThrow("超出");
	await mkdir(path.join(sshd.root, "docs"));
	expect(await workspace.query({ query: "previewFile", cwd: location, path: "docs" })).toMatchObject({ content: { kind: "unavailable" } });
	await writeFile(path.join(sshd.root, "docs", "tracked.txt"), "tracked\n");
	const git = (...args: string[]) => execGit(sshd.root, args);
	await git("add", "docs");
	await git("-c", "user.name=GUI Test", "-c", "user.email=gui@example.invalid", "commit", "--no-gpg-sign", "-m", "Track docs");
	await rm(path.join(sshd.root, "docs"), { recursive: true });
	const deleted = { query: "previewFile", cwd: location, path: "docs/tracked.txt" } as const;
	await expect(workspace.query(deleted)).resolves.toMatchObject({ content: { kind: "deleted" }, diffs: [{ title: "未暂存" }] });
	await symlink(cwd, path.join(sshd.root, "docs"));
	await expect(workspace.query(deleted)).rejects.toThrow("超出");
	await copyFile("tests/harness/tools/files/fixtures/read/two-page.pdf", path.join(sshd.root, "test.pdf"));
	const link = path.join(sshd.root, "linked.pdf");
	await symlink("test.pdf", link);
	const { content } = await workspace.query({ query: "previewFile", cwd: location, path: "linked.pdf" });
	if (content.kind !== "pdf") throw new Error("缺少 PDF 资源");
	const signal = new AbortController().signal;
	const open = () => remote.openFileResource(content.token, signal);
	const read = () => remote.readResourceBlock(content.token, 0, 4, signal);
	expect(await open()).toMatchObject({ size: content.size, mime: content.mime });
	expect(Buffer.from(await read()).toString()).toBe("%PDF");
	await writeFile(path.join(sshd.root, "test.pdf"), "changed");
	expect(await open()).toBeNull();
	await expect(read()).rejects.toMatchObject({ code: "ESTALE" });
	await rm(link);
	await symlink(path.join(cwd, "input.txt"), link);
	await expect(open()).rejects.toThrow("超出");
	await expect(read()).rejects.toThrow("超出");
	await rename(sshd.root, `${sshd.root}-moved`);
	await expect(dispatchCurrent(remote, prompt("!pwd"))).rejects.toThrow("工作目录不存在或不是文件夹");
	await writeFile(sshd.root, "not a directory");
	await expect(dispatchCurrent(remote, prompt("!pwd"))).rejects.toThrow("工作目录不存在或不是文件夹");
});
