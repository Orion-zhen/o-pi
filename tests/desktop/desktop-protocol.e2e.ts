import { _electron as electron } from "@playwright/test";
import { writeMcpChoices, writeMcpFixture } from "../helpers/mcp-fixture.ts";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test, expect, sendPrompt } from "./desktop-fixture.ts";

test.beforeEach(async ({ workspace: { agentDir } }) => { await writeMcpChoices(agentDir); });

test("从输入框发送重连命令，选择 MCP 服务后继续执行", async ({ gui: { page } }) => {
	await sendPrompt(page, "/mcp reconnect");
	const dialog = page.getByRole("dialog", { name: "MCP server", exact: true });
	await dialog.getByRole("button", { name: "first", exact: true }).click();
	await expect(page.locator(".notices")).toContainText('Reconnected to MCP server "first"');
});

test("后端异常退出会拒绝等待中的请求和新请求", async ({ gui: { app, page } }) => {
	const operation = page.evaluate(async () => {
		if (!window.opi) throw new Error("缺少桌面连接");
		const sessionId = sessionStorage.getItem("opi.session");
		if (!sessionId) throw new Error("缺少当前会话");
		return window.opi.send({
			sessionId,
			value: { action: "prompt", text: "/mcp reconnect", images: [], files: [], behavior: "steer" },
		}).then(() => "completed", String);
	});
	await expect(page.getByRole("dialog", { name: "MCP server", exact: true })).toBeVisible();
	await app.evaluate(({ app, dialog }) => {
		dialog.showErrorBox = (title, content) => { process.env.OPI_TEST_BACKEND_EXIT = `${title}: ${content}`; };
		const backend = app.getAppMetrics().find((metric) => metric.name === "opi-desktop SDK");
		if (!backend) throw new Error("缺少 SDK 后端");
		process.kill(backend.pid, "SIGKILL");
	});
	expect(await operation).toContain("SDK 后端已退出");
	await expect.poll(() => app.evaluate(() => process.env.OPI_TEST_BACKEND_EXIT)).toContain("SDK 后端已退出");
	await expect(page.evaluate(() => window.opi?.query({ sessionId: null, value: { query: "guiConfig" } }))).rejects.toThrow("SDK 后端不可用");
});

test("应用退出等待会话释放后结束后端", async ({ workspace: { cwd, env, home, agentDir } }) => {
	const shutdownLog = path.join(home, "shutdown.log");
	const script = await writeMcpFixture(home, { shutdownLog });
	await writeFile(path.join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: {
		lifecycle: { command: process.execPath, args: [script], exposure: "direct" },
	} }));
	const app = await electron.launch({ args: [path.resolve("dist/desktop/app"), "--no-sandbox", "--workspace", cwd], cwd, env });
	const child = app.process();
	try {
		const page = await app.firstWindow();
		await expect(page.locator(".workspace-select").first()).toContainText(path.basename(cwd));
		await expect.poll(() => readFile(shutdownLog, "utf8").catch(() => "")).toBe("started");
		const closed = app.waitForEvent("close");
		await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 0); });
		await closed;
		expect(await readFile(shutdownLog, "utf8")).toBe("released");
		expect(child.exitCode).toBe(0);
	} finally {
		if (child.exitCode === null && child.signalCode === null) await app.close();
	}
});
