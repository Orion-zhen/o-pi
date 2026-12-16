import { readFile, rename, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { SessionManager } from "../../../../../src/harness/session/history/manager.ts";
import { prepareRemoteSessionDir } from "../../../../../src/harness/workspace/remote/session-state/directory.ts";
import { test, expect } from "../../../helpers/workspace.ts";
import { startTestSshd } from "../../../../helpers/sshd.ts";
import { startWebProcess } from "../../../../web/web-process.ts";

test("SSH 启动无需 Git，断线后保留草稿直到重新连接", async ({ page, workspace: { env, cwd } }, info) => {
	test.skip(process.env.OPI_TEST_SSHD !== "1", "需要真实 sshd");
	const sshd = await startTestSshd({ restrictPath: true });
	const bin = path.join(sshd.dir, "bin");
	let backend: ReturnType<typeof startWebProcess> | undefined;
	try {
		await symlink("/bin/bash", path.join(bin, "bash"));
		await writeFile(path.join(sshd.root, "notes.txt"), "无 Git 的正文");
		backend = startWebProcess(cwd, { ...env, PATH: process.env.PATH ?? "" }, { workspace: `ssh://fixture${sshd.root}` });
		await page.goto(await backend.ready());
		const phone = info.project.name === "phone";
		if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click();
		const sidebar = page.locator(phone ? ".mobile-sidebar" : ".sidebar");
		if (phone) await sidebar.getByRole("button", { name: "文件", exact: true }).click();
		await sidebar.getByRole("treeitem", { name: "notes.txt", exact: true }).click();
		await expect(page.getByLabel("文件内容", { exact: true })).toContainText("无 Git 的正文");
		await expect(page.getByText(/Git 差异不可用/)).toBeVisible();
		await page.getByRole("button", { name: "收起会话信息" }).click();
		const editor = page.locator(".message-editor");
		await editor.fill("检查 @~/bi"); await editor.press("Tab");
		await page.getByRole("button", { name: "~/bin/", exact: true }).click();
		await editor.press("Tab");
		await page.getByRole("button", { name: "~/bin/opi-remote-worker", exact: true }).click();
		await expect(editor).toHaveValue("检查 @~/bin/opi-remote-worker ");
		await editor.fill('!echo "$PPID" > worker.pid');
		await page.getByRole("button", { name: "执行命令", exact: true }).click();
		const status = page.locator(".connection-status");
		await expect.poll(() => readFile(path.join(sshd.root, "worker.pid"), "utf8").catch(() => "")).toMatch(/^\d+\n$/);
		await editor.fill("断线时的草稿");
		process.kill(Number(await readFile(path.join(sshd.root, "worker.pid"), "utf8")), "SIGTERM");
		await expect(status).toHaveText("SSH 已断开");
		const send = page.getByRole("button", { name: "发送", exact: true });
		await expect(send).toBeDisabled();
		const reconnect = page.getByRole("button", { name: "重新连接 SSH" });
		await expect(editor).toHaveValue("断线时的草稿");
		await reconnect.click();
		await expect(status).toHaveText("就绪");
		await expect(send).toBeEnabled();
		await expect(editor).toHaveValue("断线时的草稿");
	} finally { await page.context().close(); try { await backend?.close(); } finally { await sshd.dispose(); } }
});

test("SSH 历史连接失败仍可阅读，重试成功后在原会话继续", async ({ page, workspace: { env, cwd, agentDir } }, info) => {
	test.skip(process.env.OPI_TEST_SSHD !== "1", "需要真实 sshd");
	const sshd = await startTestSshd();
	const backend = startWebProcess(cwd, { ...env, PATH: process.env.PATH ?? "" });
	try {
		const dir = await prepareRemoteSessionDir(agentDir, { protocol: "ssh", authority: "fixture", path: sshd.root });
		const manager = SessionManager.create(dir, dir);
		manager.appendSessionInfo("远端历史");
		manager.appendMessage({ role: "user", content: "只读模式里的问题", timestamp: 1 });
		manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "已保存在宿主的答复" }], timestamp: 2,
			api: "openai-completions", provider: "fixture", model: "test", stopReason: "stop",
			usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
		await rename(sshd.root, `${sshd.root}-moved`);
		await page.goto(await backend.ready());
		const phone = info.project.name === "phone";
		if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click();
		await page.locator(phone ? ".mobile-sidebar" : ".sidebar").getByRole("combobox", { name: "工作区" }).click();
		await page.locator(".workspace-options").getByText("远程", { exact: true }).click();
		await page.getByRole("option", { name: `ssh://fixture${sshd.root}`, exact: true }).click();
		const reply = page.locator(".transcript").getByText("已保存在宿主的答复", { exact: true });
		const reconnect = page.getByRole("button", { name: "重新连接 SSH" });
		await expect(reply).toBeVisible();
		await expect(page.locator(".message-editor")).toHaveCount(0);
		await rename(`${sshd.root}-moved`, sshd.root);
		await reconnect.click();
		await expect(page.locator(".message-editor")).toBeEnabled();
		await expect(reconnect).toHaveCount(0);
		await expect(reply).toBeVisible();
		await page.getByRole("textbox", { name: "消息", exact: true }).fill("!pwd");
		await page.getByRole("button", { name: "执行命令", exact: true }).click();
		await expect(page.locator(".transcript")).toContainText(sshd.root);
	} finally { await page.context().close(); try { await backend.close(); } finally { await sshd.dispose(); } }
});

test("SSH 分组只切换列表，连接后显示主机并读取远端文件", async ({ page, workspace: { env, cwd } }, info) => {
	test.skip(process.env.OPI_TEST_SSHD !== "1", "需要真实 sshd");
	const sshd = await startTestSshd();
	const backend = startWebProcess(cwd, { ...env, PATH: process.env.PATH ?? "" });
	try {
		await writeFile(path.join(sshd.root, "remote-only.txt"), "远程正文");
		const pending: (() => void)[] = [];
		let holdEvents = false;
		await page.routeWebSocket("**/api/events*", socket => {
			socket.connectToServer().onMessage(message => {
				if (holdEvents) pending.push(() => socket.send(message));
				else socket.send(message);
			});
		});
		await page.goto(await backend.ready());
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("原会话的草稿");
		const phone = info.project.name === "phone";
		const sidebar = page.locator(phone ? ".mobile-sidebar" : ".sidebar");
		const openSidebar = async () => { if (phone && !await page.locator('.mobile-sidebar[data-state="open"]').count()) await page.getByRole("button", { name: "菜单", exact: true }).click(); };
		await openSidebar();
		const picker = sidebar.getByRole("combobox", { name: "工作区", exact: true });
		await picker.click();
		const popover = page.locator(".workspace-options");
		await popover.getByText("远程", { exact: true }).click();
		await expect(picker).toHaveAttribute("aria-description", cwd);
		await popover.getByRole("button", { name: "连接远程工作区", exact: true }).click();
		const host = popover.getByRole("textbox", { name: "主机名" });
		const remotePath = popover.getByRole("textbox", { name: "远端路径" });
		const connect = popover.getByRole("button", { name: "连接", exact: true });
		await expect(host).toBeFocused();
		await expect(connect).toBeDisabled();
		await host.fill("fixture");
		await expect(connect).toBeEnabled();
		await remotePath.fill(sshd.root);
		holdEvents = true;
		await connect.click();
		// 工作区请求已成功，目标会话的事件还未到达标签页。
		await expect(popover).not.toBeVisible();
		await expect(page.locator(".transcript h1")).toHaveText("正在加载");
		await expect(editor).toHaveCount(0);
		holdEvents = false;
		pending.splice(0).forEach(deliver => deliver());
		await expect(editor).toHaveValue("");
		await openSidebar();
		await expect(picker).toContainText(`fixture:${path.basename(sshd.root)}`);
		await picker.click();
		const selected = popover.getByRole("group", { name: "SSH fixture", exact: true }).getByRole("option", { selected: true });
		await expect(selected).toHaveText(sshd.root);
		await popover.getByText("本机", { exact: true }).click();
		await expect(popover.getByRole("option", { name: cwd })).toBeVisible();
		await page.keyboard.press("Escape");
		await openSidebar();
		if (phone) await sidebar.getByRole("button", { name: "文件", exact: true }).click();
		await sidebar.getByRole("treeitem", { name: "remote-only.txt", exact: true }).click();
		await expect(page.getByLabel("文件内容", { exact: true })).toContainText("远程正文");
	} finally { await page.context().close(); try { await backend.close(); } finally { await sshd.dispose(); } }
});
