import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "../../../helpers/fixture.ts";
import { openSettings, selectSettingsCategory } from "../../../helpers/settings-steps.ts";

async function open(page: Page) {
	await openSettings(page, "文件处理");
	return page.getByRole("region", { name: "LSP 服务器", exact: true });
}

const isServerRequest = (body: string | null) => body?.includes('"lspServers"') === true;

test("LSP 设置只检查命令，折叠支持键盘，刷新读取安装结果而非草稿", async ({ gui: { page }, workspace: { cwd, agentDir } }) => {
	const marker = path.join(cwd, "lsp-started");
	const command = [process.execPath, "-e", `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`];
	const newCommand = `./new-lsp${process.platform === "win32" ? ".exe" : ""}`;
	const servers = {
		local: { enabled: false, command, languages: { typescript: "*.ts" } },
		missing: { command: [newCommand], languages: { python: "*.py" } },
	};
	await writeFile(path.join(agentDir, "configs", "lsp.jsonc"), JSON.stringify({ servers }));
	const project = path.join(cwd, ".pi", "configs");
	await mkdir(project, { recursive: true });
	await writeFile(path.join(project, "lsp.jsonc"), JSON.stringify({ servers: {
		local: { languages: { javascript: "*.js" } },
		remote: { tcp: { host: "127.0.0.1", port: 2087 }, languages: { go: "*.go" } },
	} }));
	const section = await open(page);
	const local = section.getByRole("article", { name: "LSP 服务器 local", exact: true });
	const missing = section.getByRole("article", { name: "LSP 服务器 missing", exact: true });
	await expect(local.getByText("可用", { exact: true })).toBeVisible();
	await expect(local).toContainText("typescript, javascript");
	await expect(missing.getByText("不可用", { exact: true })).toBeVisible();
	await expect(section).toContainText(path.join(project, "lsp.jsonc"));
	const trigger = local.getByRole("button", { name: "查看 local 详情", exact: true });
	await trigger.focus();
	await trigger.press("Enter");
	await expect(trigger).toHaveAttribute("aria-expanded", "true");
	await expect(local.getByText(JSON.stringify(command), { exact: true })).toBeVisible();
	await expect(local.getByText(process.execPath, { exact: true })).toBeVisible();
	await trigger.press("Enter");
	await expect(trigger).toHaveAttribute("aria-expanded", "false");
	const remote = section.getByRole("article", { name: "LSP 服务器 remote", exact: true });
	await expect(remote.getByRole("button")).toContainText("TCP");
	await remote.getByRole("button").click();
	await expect(remote.getByText("127.0.0.1:2087", { exact: true })).toBeVisible();

	await page.getByRole("region", { name: "代码智能", exact: true }).getByRole("button", { name: "lsp.jsonc", exact: true }).click();
	await page.getByRole("textbox", { name: "lsp 全局 JSONC", exact: true }).fill(JSON.stringify({ servers: {
		...servers, local: { ...servers.local, command: ["definitely-missing-draft-lsp"] },
	} }));
	await writeFile(path.resolve(cwd, newCommand), "not executed", { mode: 0o755 });
	await section.getByRole("button", { name: "刷新", exact: true }).click();
	await expect(missing.getByText("可用", { exact: true })).toBeVisible();
	await expect(local.getByText("可用", { exact: true })).toBeVisible();
	await expect(page.getByRole("textbox", { name: "lsp 全局 JSONC", exact: true })).toContainText("definitely-missing-draft-lsp");
	await selectSettingsCategory(page, "网络访问");
	await rm(path.resolve(cwd, newCommand));
	await selectSettingsCategory(page, "文件处理");
	await expect(missing.getByText("不可用", { exact: true })).toBeVisible();
	await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
	expect(await section.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test("LSP 命令查询失败可刷新重试，缺失命令展示修复提示", async ({ gui: { page }, workspace: { agentDir } }) => {
	await writeFile(path.join(agentDir, "configs", "lsp.jsonc"), JSON.stringify({ servers: {
		missing: { command: ["definitely-missing-gui-lsp"], languages: { typescript: "*.ts" } },
	} }));
	let fail = true;
	await page.route("**/api/query", async (route) => {
		if (!isServerRequest(route.request().postData())) return route.continue();
		if (fail) { fail = false; return route.fulfill({ status: 503, body: "命令检查暂时失败" }); }
		return route.continue();
	});
	const section = await open(page);
	await expect(section.getByRole("alert")).toHaveText("命令检查暂时失败");
	await section.getByRole("button", { name: "刷新", exact: true }).click();
	await expect(section.getByRole("article").getByText("不可用", { exact: true })).toBeVisible();
	const trigger = section.getByRole("button", { name: "查看 missing 详情", exact: true });
	await trigger.click();
	await expect(section.getByText('["definitely-missing-gui-lsp"]', { exact: true })).toBeVisible();
	await expect(section.getByText("请确认工作区所在机器已安装该命令，且可通过 PATH 或配置路径找到。")).toBeVisible();
	await expect(section.getByRole("alert")).toHaveCount(0);
});
