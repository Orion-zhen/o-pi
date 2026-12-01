import path from "node:path";
import { execFile } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { copyFile, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { getAgentDir, SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import * as ssh from "../../../../src/harness/remote-workspaces/workspace.ts";
import { prepareRemoteSessionDir } from "../../../../src/harness/remote-workspaces/session-state/directory.ts";
import { storeSession } from "../../helpers/session-fixture.ts";
import { assistant, call, result } from "../../helpers/transcript-fixtures.ts";
import type { GuiEvent } from "../../../../src/gui/shared/protocol/events.ts";
import { startTestSshd } from "../../../helpers/sshd.ts";
import type { GuiClient } from "../../../../src/gui/host/client.ts";
import { fileResourceResponse } from "../../../../src/gui/host/workspace/file-resource.ts";
import { readSessionIndex } from "../../../../src/gui/host/catalog/session-index.ts";

export function sshWorkspaceTests(context: () => { host: GuiClient; cwd: string }) {
	it("SSH 离线时仍可查看历史附件和改名，但不能发送命令或预览远端文件", async () => {
		const { host } = context();
		const dir = await prepareRemoteSessionDir(getAgentDir(), { protocol: "ssh", authority: "fixture", path: "/offline" });
		const manager = SessionManager.create(dir, dir);
		manager.appendMessage({ role: "user", timestamp: 99, content: [{ type: "text", text: "之前的问题" }, { type: "image", mimeType: "image/png", data: "YWJj" }] });
		manager.appendMessage(assistant([call]));
		const content = [{ type: "text" as const, text: "保存在宿主的结果\n".repeat(9000) }];
		manager.appendMessage({ ...result, content });
		const file = manager.getSessionFile();
		if (!file) throw new Error("会话未持久化");
		const events: GuiEvent[] = [];
		const unsubscribe = host.subscribe(event => events.push(event));
		const connect = vi.spyOn(ssh, "openRemoteWorkspace").mockRejectedValue(new Error("测试主机不可达"));
		const location = "ssh://fixture/offline";
		try {
			await host.dispatch({ action: "workspace", path: location });
			const history = events.findLast(event => event.type === "offlineHistory")?.value;
			expect(history).toMatchObject({ sessionId: manager.getSessionId(), connectionError: "测试主机不可达" });
			const messages = history?.entries.flatMap(entry => entry.messages);
			const user = messages?.find(message => message.role === "user");
			const image = Array.isArray(user?.content) && user.content.find(block => block.type === "image");
			const output = messages?.find(message => message.role === "toolResult")?.output;
			if (!image || output?.kind !== "reference") throw new Error("缺少已保存的历史附件");
			await expect(host.query({ query: "image", id: image.imageId })).resolves.toBe("YWJj");
			expect(await host.query({ query: "toolOutput", id: output.id })).toMatchObject({ content });
			await expect(host.dispatch({ action: "prompt", text: "!pwd", images: [], files: [], behavior: "followUp" })).rejects.toThrow("只读");
			await expect(host.query({ query: "previewFile", cwd: location, path: "input.txt" })).rejects.toThrow("只读");
			await host.dispatch({ action: "rename", name: "离线改名" });
			expect(SessionManager.open(file).getSessionName()).toBe("离线改名");
			expect(events.findLast(event => event.type === "offlineHistory")?.value.name).toBe("离线改名");
		} finally { unsubscribe(); connect.mockRestore(); }
	});

	it("删除当前离线历史后，不回滚到已注销的会话", async () => {
		const { host, cwd } = context();
		const dir = await prepareRemoteSessionDir(getAgentDir(), { protocol: "ssh", authority: "fixture", path: "/offline" });
		const file = path.join(dir, "offline.jsonl");
		await writeFile(file, JSON.stringify({ type: "session", version: 3, id: "offline", timestamp: new Date().toISOString(), cwd: dir }) + "\n");
		const connect = vi.spyOn(ssh, "openRemoteWorkspace").mockRejectedValue(new Error("主机不可达"));
		try {
			await host.dispatch({ action: "openSession", path: file });
			await host.dispatch({ action: "deleteSession", path: file });
			await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
			expect(host.selected).toBeUndefined();
			await host.dispatch({ action: "workspace", path: cwd });
			expect(host.execution.snapshot().cwd).toBe(cwd);
		} finally { connect.mockRestore(); }
	});

	it("JSONL 导入保留原 SSH 工作区，原目录缺失时也可以回退到当前 SSH 工作区", async () => {
		const { host, cwd } = context();
		const dir = await prepareRemoteSessionDir(getAgentDir(), { protocol: "ssh", authority: "fixture", path: "/archive" });
		const connect = vi.spyOn(ssh, "openRemoteWorkspace").mockRejectedValue(new Error("主机不可达"));
		try {
			for (const original of [dir, path.join(cwd, "missing")]) {
				const header = { type: "session", version: 3, id: "source", timestamp: new Date().toISOString(), cwd: original };
				await host.dispatch({ action: "import", content: JSON.stringify(header) });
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
		await writeFile(copy, JSON.stringify({ type: "session", version: 3, id: "copied", timestamp: new Date().toISOString(), cwd: dir }) + "\n");
		expect((await readSessionIndex()).files.map(entry => entry.path)).not.toContain(copy);
		await expect(host.dispatch({ action: "openSession", path: copy })).rejects.toThrow("工作区不匹配");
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
			const settingsFile = path.join(profile, "settings.json");
			const settings = JSON.parse(await readFile(settingsFile, "utf8"));
			await writeFile(settingsFile, JSON.stringify({ ...settings, defaultProjectTrust: "ask" }));
			await host.dispatch({ action: "workspace", path: `ssh://fixture${root}` });
			expect(host.execution.dialogs.list()).toEqual([]);

			const prompts = path.join(root, ".pi/prompts");
			await mkdir(prompts, { recursive: true });
			await writeFile(path.join(prompts, "project-check.md"), "Check the project");
			const opening = host.dispatch({ action: "reload" });
			await expect.poll(() => host.selected?.dialogs?.list()[0]?.title).toBe(`信任项目：fixture:${root}`);
			const dialog = host.selected?.dialogs?.list()[0];
			if (!dialog) throw new Error("缺少项目信任确认");
			await host.dispatch({ action: "dialog", id: dialog.id, value: "不信任项目" });
			await opening;
			expect(host.runtime.services.settingsManager.isProjectTrusted()).toBe(false);
			await host.dispatch({ action: "new" });
			expect(host.execution.snapshot().commands.map(command => command.name)).not.toContain("project-check");
			expect(host.execution.snapshot().toolDefaultsChanged).toBeNull();
		} finally { try { await host.host.dispose(); } finally { await sshd.dispose(); } }
	});

	it.runIf(process.env.OPI_TEST_SSHD === "1")("SSH 保存到远端项目，新会话使用项目默认值，续聊保留分支选择", async () => {
		const { host } = context();
		const sshd = await startTestSshd();
		const remote = host.host.createClient();
		const file = path.join(getAgentDir(), "settings.json");
		const settings = JSON.parse(await readFile(file, "utf8"));
		const original = JSON.stringify({ ...settings, defaultProjectTrust: "always", defaultTools: ["read", "-tool_search"] });
		const defaults = ["bash", "edit", "find", "grep", "ls", "read", "skill", "webfetch", "websearch", "write"];
		try {
			await writeFile(file, original);
			await host.dispatch({ action: "new" });
			await remote.dispatch({ action: "workspace", path: `ssh://fixture${sshd.root}` });
			expect(host.execution.snapshot().modelTools).toEqual(["read"]);
			expect(remote.execution.snapshot().modelTools.toSorted()).toEqual(defaults);
			await remote.dispatch({ action: "tool", name: "bash", enabled: false });
			expect(remote.execution.snapshot().toolDefaultsChanged).toBe(true);
			await remote.dispatch({ action: "persistTools" });
			expect(remote.execution.snapshot().toolDefaultsChanged).toBe(false);
			const selected = defaults.filter(name => name !== "bash");
			const projectFile = path.join(sshd.root, ".pi/settings.json");
			expect(JSON.parse(await readFile(projectFile, "utf8")).defaultTools.toSorted()).toEqual(selected);
			await remote.dispatch({ action: "tool", name: "websearch", enabled: false });
			expect(await readFile(file, "utf8")).toBe(original);
			await remote.dispatch({ action: "reload" });
			const branch = selected.filter(name => name !== "websearch");
			expect(remote.execution.snapshot().modelTools.toSorted()).toEqual(branch);
			await writeFile(path.join(sshd.root, "input.txt"), "remote marker\n");
			await remote.dispatch({ action: "prompt", text: "Copy input", images: [], files: [], behavior: "followUp" });
			const sessionFile = remote.runtime.session.sessionFile;
			if (!sessionFile) throw new Error("缺少 SSH 会话文件");
			await remote.dispatch({ action: "new" });
			expect(remote.execution.snapshot().modelTools.toSorted()).toEqual(selected);
			await remote.dispatch({ action: "openSession", path: sessionFile });
			expect(remote.execution.snapshot().modelTools.toSorted()).toEqual(branch);
			expect(remote.execution.snapshot().toolDefaultsChanged).toBe(true);
		} finally { try { await host.host.dispose(); } finally { await sshd.dispose(); } }
	});

	it.runIf(process.env.OPI_TEST_SSHD === "1")("复制会话到 SSH 目录后释放临时连接，保留当前会话", async () => {
		const { host, cwd } = context();
		const sshd = await startTestSshd();
		const location = `ssh://fixture${sshd.root}`;
		const connect = vi.spyOn(ssh, "openRemoteWorkspace");
		try {
			const file = await storeSession({ cwd, agentDir: getAgentDir(), provider: "gui-fixture" });
			await host.dispatch({ action: "openSession", path: file });
			const source = host.selected;
			await host.dispatch({ action: "restoreSession", path: location });
			const temporary = await connect.mock.results[0]?.value;
			expect(temporary?.disconnected()).toBe(true);
			expect(host.selected).toBe(source);
			expect((await readSessionIndex([location])).sessions).toHaveLength(1);
		} finally { connect.mockRestore(); try { await host.host.dispose(); } finally { await sshd.dispose(); } }
	});

	it.runIf(process.env.OPI_TEST_SSHD === "1")("SSH 工作区与本机会话隔离执行，CLI 可续聊，工作台读取远端文件", async () => {
		const { host, cwd } = context();
		const sshd = await startTestSshd();
		const remote = host.host.createClient();
		const location = `ssh://fixture${sshd.root}`;
		const prompt = (text: string) => ({ action: "prompt", text, images: [], files: [], behavior: "followUp" } as const);
		try {
			await writeFile(path.join(sshd.root, "input.txt"), "remote marker\n");
			await remote.dispatch({ action: "workspace", path: `ssh://fixture:${path.relative(sshd.dir, sshd.root)}` });
			expect(remote.execution.snapshot().cwd).toBe(location);
			expect(host.execution.snapshot().cwd).toBe(cwd);
			await Promise.all([remote.dispatch(prompt("!pwd; cat input.txt")), host.dispatch(prompt("!pwd; cat input.txt"))]);
			expect(remote.runtime.session.messages.at(-1)).toMatchObject({ role: "bashExecution", output: `${sshd.root}\nremote marker\n` });
			expect(host.runtime.session.messages.at(-1)).toMatchObject({ role: "bashExecution", output: `${cwd}\ninput\n` });
			await writeFile(path.join(getAgentDir(), "configs", "approval-gate.jsonc"),
				'{"tools":{"write":{"default_action":"ask"}}}');
			const task = remote.dispatch(prompt("Read input, write output"));
			await expect.poll(() => remote.execution.dialogs.list()[0]).toMatchObject({ kind: "toolApproval", approval: { cwd: `SSH fixture:${sshd.root}` } });
			const [dialog] = remote.execution.dialogs.list();
			if (!dialog) throw new Error("缺少远端写入审批");
			await remote.dispatch({ action: "dialog", id: dialog.id, value: "Allow once" });
			await task;
			expect(JSON.stringify(remote.runtime.session.messages.filter(m => m.role === "toolResult" && m.toolName === "read"))).toContain("remote marker");
			expect(await readFile(path.join(sshd.root, "output.txt"), "utf8")).toBe("GUI SDK result\n");
			await expect(readFile(path.join(cwd, "output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
			const file = remote.runtime.session.sessionManager.getSessionFile();
			if (!file) throw new Error("缺少 SSH 会话文件");
			expect(SessionManager.open(file).getCwd()).toBe(path.dirname(file));
			expect((await readSessionIndex([location])).sessions).toEqual([expect.objectContaining({ cwd: location, path: file })]);
			const id = remote.runtime.session.sessionId;
			await remote.dispatch({ action: "new" });
			const cli = promisify(execFile)("bun", [path.resolve("src/tui/main.ts"), "--ssh", `fixture:~/${path.relative(sshd.dir, sshd.root)}`, "--session", id,
				"--offline", "--no-approve", "--no-mcp", "--mode", "rpc"], { cwd, timeout: 8000 });
			const { stdin, stdout } = cli.child;
			if (!stdin || !stdout) throw new Error("缺少 CLI 管道");
			createInterface({ input: stdout }).on("line", line => {
				if (JSON.parse(line).id === "history") stdin.write('{"type":"set_session_name","id":"rename","name":"CLI 续聊"}\n');
				else if (JSON.parse(line).id === "rename") stdin.end();
			});
			stdin.write('{"type":"get_messages","id":"history"}\n');
			expect((await cli).stdout).toContain("remote marker");
			await remote.dispatch({ action: "openSession", path: file });
			expect(remote.execution.snapshot()).toMatchObject({ cwd: location, name: "CLI 续聊" });
			expect(await remote.query({ query: "files", prefix: "out" })).toEqual(["output.txt"]);
			for (const name of ['quoted".txt', `quoted'".txt`]) await writeFile(path.join(sshd.root, name), "");
			expect(await remote.query({ query: "files", prefix: "quoted" })).toEqual(['quoted".txt']);
			await writeFile(path.join(sshd.root, "remote-lsp"), "", { mode: 0o700 });
			await writeFile(path.join(getAgentDir(), "configs", "lsp.jsonc"), JSON.stringify({ servers: {
				remote: { command: ["./remote-lsp"], languages: { python: "*.py" } },
			} }));
			expect((await remote.query({ query: "lspServers", cwd: location })).servers).toMatchObject([{ transport: { executable: path.posix.join(sshd.root, "remote-lsp") } }]);
			expect(await remote.query({ query: "workspaceGit", cwd: location })).toBeNull();
			await remote.dispatch(prompt("!git init -q -b main"));
			expect(await remote.query({ query: "workspaceGit", cwd: location })).toMatchObject({ branch: "main", changes: expect.arrayContaining([{ status: "?", path: "input.txt" }]) });
			expect(await remote.query({ query: "previewFile", cwd: location, path: "input.txt" })).toMatchObject({ content: { text: "remote marker\n" }, diffs: [{ title: "未跟踪" }] });
			await symlink(cwd, path.join(sshd.root, "outside"));
			await expect(remote.query({ query: "previewFile", cwd: location, path: "outside/input.txt" })).rejects.toThrow("超出");
			await mkdir(path.join(sshd.root, "docs"));
			expect(await remote.query({ query: "previewFile", cwd: location, path: "docs" })).toMatchObject({ content: { kind: "unavailable" } });
			await writeFile(path.join(sshd.root, "docs", "tracked.txt"), "tracked\n");
			const git = (...args: string[]) => promisify(execFile)("git", args, { cwd: sshd.root });
			await git("add", "docs");
			await git("-c", "user.name=GUI Test", "-c", "user.email=gui@example.invalid", "commit", "-m", "Track docs");
			await rm(path.join(sshd.root, "docs"), { recursive: true });
			const deleted = { query: "previewFile", cwd: location, path: "docs/tracked.txt" } as const;
			await expect(remote.query(deleted)).resolves.toMatchObject({ content: { kind: "deleted" }, diffs: [{ title: "未暂存" }] });
			await symlink(cwd, path.join(sshd.root, "docs"));
			await expect(remote.query(deleted)).rejects.toThrow("超出");
			await copyFile("tests/harness/file-tools/fixtures/read/two-page.pdf", path.join(sshd.root, "test.pdf"));
			const link = path.join(sshd.root, "linked.pdf");
			await symlink("test.pdf", link);
			const { content } = await remote.query({ query: "previewFile", cwd: location, path: "linked.pdf" });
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
			await expect(remote.dispatch(prompt("!pwd"))).rejects.toThrow("工作目录不存在或不是文件夹");
			await writeFile(sshd.root, "not a directory");
			await expect(remote.dispatch(prompt("!pwd"))).rejects.toThrow("工作目录不存在或不是文件夹");
		} finally { try { await host.host.dispose(); } finally { await sshd.dispose(); } }
	});
}
