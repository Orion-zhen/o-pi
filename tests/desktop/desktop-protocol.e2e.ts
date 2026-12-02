import { _electron as electron } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "./desktop-fixture.ts";

test.beforeEach(async ({ workspace: { agentDir, home } }) => {
	await mkdir(path.join(agentDir, "extensions"), { recursive: true });
	await writeFile(path.join(agentDir, "extensions", "protocol.ts"), `
		import { appendFile } from "node:fs/promises";
		export default function (pi) {
			pi.registerCommand("protocol-dialog", { description: "协议验证", async handler(_args, ctx) {
				const value = await ctx.ui.input("协议确认");
				if (value) ctx.ui.notify("已确认: " + value);
			} });
			pi.on("session_shutdown", async () => {
				await appendFile(${JSON.stringify(path.join(home, "shutdown.log"))}, "released\\n");
			});
		}
	`);
});

test("从输入框发送扩展命令，在弹窗提交后继续执行", async ({ gui: { page } }) => {
	const editor = page.getByRole("textbox", { name: "消息", exact: true });
	await editor.fill("/protocol-dialog");
	await editor.press("ControlOrMeta+Enter");
	const dialog = page.getByRole("dialog", { name: "协议确认", exact: true });
	await dialog.getByLabel("输入内容").fill("通信正常");
	await dialog.getByRole("button", { name: "提交", exact: true }).click();
	await expect(page.locator(".notices")).toContainText("已确认: 通信正常");
});

test("后端异常退出会拒绝等待中的请求和新请求", async ({ gui: { app, page } }) => {
	const operation = page.evaluate(async () => {
		if (!window.opi) throw new Error("缺少桌面连接");
		return window.opi.send({ action: "prompt", text: "/protocol-dialog", images: [], files: [], behavior: "steer" }, sessionStorage.getItem("opi.session"))
			.then(() => "completed", String);
	});
	await expect(page.getByRole("dialog", { name: "协议确认", exact: true })).toBeVisible();
	await app.evaluate(({ app, dialog }) => {
		dialog.showErrorBox = (title, content) => { process.env.OPI_TEST_BACKEND_EXIT = `${title}: ${content}`; };
		const backend = app.getAppMetrics().find((metric) => metric.name === "opi-desktop SDK");
		if (!backend) throw new Error("缺少 SDK 后端");
		process.kill(backend.pid, "SIGKILL");
	});
	expect(await operation).toContain("SDK 后端已退出");
	await expect.poll(() => app.evaluate(() => process.env.OPI_TEST_BACKEND_EXIT)).toContain("SDK 后端已退出");
	await expect(page.evaluate(() => window.opi?.query({ query: "guiConfig" }, null))).rejects.toThrow("SDK 后端不可用");
});

test("应用退出等待会话释放后结束后端", async ({ workspace: { cwd, env, home } }) => {
	const app = await electron.launch({ args: [path.resolve("dist/desktop/app"), "--no-sandbox", "--workspace", cwd], cwd, env });
	const child = app.process();
	try {
		const page = await app.firstWindow();
		await expect(page.locator(".workspace-select").first()).toContainText(path.basename(cwd));
		await writeFile(path.join(home, "shutdown.log"), "");
		const closed = app.waitForEvent("close");
		await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 0); });
		await closed;
		expect(await readFile(path.join(home, "shutdown.log"), "utf8")).toContain("released\n");
		expect(child.exitCode).toBe(0);
	} finally {
		if (child.exitCode === null && child.signalCode === null) await app.close();
	}
});
