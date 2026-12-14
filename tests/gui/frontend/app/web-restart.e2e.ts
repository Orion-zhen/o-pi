import path from "node:path";
import { test, expect } from "../../helpers/workspace.ts";
import { startWebProcess } from "../../../web/web-process.ts";

test("启动目录不存在时显示错误，选择有效目录后退出错误状态", async ({ page, workspace: { cwd, env } }, info) => {
	const backend = startWebProcess(cwd, env, { workspace: path.join(cwd, "missing-project") });
	try {
		await page.goto(await backend.ready());
		const error = page.locator(".session-placeholder").getByRole("alert");
		await expect(error).toContainText("missing-project");
		await page.reload();
		await expect(error).toContainText("missing-project");
		await expect(page.locator(".connection-status")).toHaveText("启动失败");
		await expect(page.getByRole("heading", { name: "正在加载" })).toHaveCount(0);
		if (info.project.name === "phone") await page.getByRole("button", { name: "菜单", exact: true }).click();
		await page.getByRole("combobox", { name: "工作区", exact: true }).click();
		await page.getByRole("button", { name: "打开文件夹", exact: true }).click();
		await page.getByRole("button", { name: "选择此目录" }).click();
		await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeEditable();
		await expect(error).toHaveCount(0);
	} finally { await page.context().close(); await backend.close(); }
});

test("同一服务断线后恢复会话和报告订阅，服务重启后旧标签页提示刷新", async ({ page, workspace: { cwd, env } }, info) => {
	let backend = startWebProcess(cwd, env);
	try {
		const drop = Promise.withResolvers<() => void>();
		await page.routeWebSocket("**/api/events*", socket => {
			socket.connectToServer();
			drop.resolve(() => socket.close({ code: 1000 }));
		});
		const url = await backend.ready();
		await page.goto(url);
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await expect(editor).toBeEditable();
		await editor.fill("保留草稿");
		const report = page.getByRole("tabpanel", { name: "会话统计" }).getByRole("button", { name: "会话详情" });
		if (info.project.name === "desktop") {
			await page.getByRole("tab", { name: "会话统计" }).click();
			await expect(report).toBeVisible();
		}
		const reconnect = page.waitForEvent("websocket");
		(await drop.promise)();
		await expect(page.getByRole("heading", { name: "正在加载" })).toBeVisible();
		await reconnect;
		await expect(page.locator(".connection-status")).toHaveText("就绪");
		await expect(editor).toHaveValue("保留草稿");
		if (info.project.name === "desktop") await expect(report).toBeVisible();
		await backend.close();
		backend = startWebProcess(cwd, env, { port: new URL(url).port });
		await backend.ready();
		await expect(page.getByRole("heading", { name: "请刷新页面" })).toBeVisible();
		await expect(editor).toHaveCount(0);
		await page.getByRole("button", { name: "刷新页面", exact: true }).click();
		await expect(editor).toBeEditable();
		await expect(page.locator(".connection-status")).toHaveText("就绪");
	} finally { await page.context().close(); await backend.close(); }
});
