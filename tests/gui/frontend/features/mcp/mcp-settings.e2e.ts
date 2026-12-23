import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "../../../helpers/fixture.ts";
import { selectSetting, selectSettingsCategory } from "../../../helpers/settings-steps.ts";

const original = {
	autoEnableCodemode: false, custom: { keep: true },
	mcpServers: { docs: { url: "https://example.com/private?token=not-in-summary", enabled: false,
		headers: { Authorization: "Bearer ${DOCS_TOKEN}" }, oauth: { clientId: "keep", custom: "keep" }, extra: [1, 2] } },
};
const settings = (page: Page) => page.getByRole("dialog", { name: "设置", exact: true });
const mcp = (page: Page) => settings(page).getByRole("region", { name: "MCP 服务", exact: true });
const form = (page: Page) => mcp(page).getByRole("article").and(page.locator('[data-state="open"]'));
async function open(page: Page) {
	if ((page.viewportSize()?.width ?? 1200) < 768) await page.getByRole("button", { name: "菜单", exact: true }).click();
	await page.getByRole("button", { name: "设置", exact: true }).click();
	await selectSettingsCategory(page, "服务集成");
}

test.beforeEach(async ({ workspace: { agentDir } }) => {
	await writeFile(path.join(agentDir, "mcp.json"), JSON.stringify(original));
});

test("开关、展开、复制与确认删除服务，保存前不改文件", async ({ gui: { page }, workspace: { agentDir } }) => {
	await open(page);
	const row = mcp(page).getByRole("article", { name: "MCP 服务 docs", exact: true });
	const enabled = row.getByRole("switch", { name: "docs", exact: true });
	await expect(enabled).not.toBeChecked();
	await enabled.click();
	await expect(enabled).toBeChecked();
	const address = row.getByRole("textbox", { name: "服务地址", exact: true });
	await row.getByRole("button", { name: "编辑 docs", exact: true }).click();
	await expect(address).toHaveValue(original.mcpServers.docs.url);
	await row.getByRole("button", { name: "收起 docs", exact: true }).click();
	await expect(address).toBeHidden();
	await row.getByRole("button", { name: "复制服务 docs", exact: true }).click();
	const copy = mcp(page).getByRole("article", { name: "MCP 服务 docs-copy", exact: true });
	await expect(copy).toBeVisible();
	await copy.getByRole("button", { name: "删除服务 docs-copy", exact: true }).click();
	const confirm = copy.getByRole("button", { name: "确认删除服务 docs-copy", exact: true });
	await expect(confirm).toBeVisible();
	await confirm.press("Escape");
	await expect(copy.getByRole("button", { name: "删除服务 docs-copy", exact: true })).toBeVisible();
	await copy.getByRole("button", { name: "删除服务 docs-copy", exact: true }).click();
	await confirm.click();
	await expect(copy).toHaveCount(0);
	await row.getByRole("button", { name: "删除服务 docs", exact: true }).click({ modifiers: ["ControlOrMeta"] });
	await expect(row).toHaveCount(0);
	expect(JSON.parse(await readFile(path.join(agentDir, "mcp.json"), "utf8"))).toEqual(original);
});

test("服务名称弹性同行与窄屏换行，校验提示独占下一行", async ({ gui: { page } }) => {
	await open(page);
	await mcp(page).getByRole("button", { name: "编辑 docs", exact: true }).click();
	const input = form(page).getByLabel("服务名称", { exact: true });
	const field = form(page).locator(".mcp-field").filter({ has: page.getByLabel("服务名称", { exact: true }) });
	const label = field.locator("label");
	await label.click();
	await expect(input).toBeFocused();
	const labelBox = await label.boundingBox();
	const inputBox = await input.boundingBox();
	if (!labelBox || !inputBox) throw new Error("服务名称字段不可见");
	const inline = labelBox.x + labelBox.width < inputBox.x;
	if (test.info().project.name === "desktop") expect(inline).toBe(true);
	if (inline) expect(Math.abs(labelBox.y + labelBox.height / 2 - inputBox.y - inputBox.height / 2)).toBeLessThan(1);
	else expect(inputBox.y).toBeGreaterThanOrEqual(labelBox.y + labelBox.height);
	await input.fill("");
	const error = field.getByRole("alert");
	await expect(error).toBeVisible();
	const errorBox = await error.boundingBox();
	if (!errorBox) throw new Error("服务名称校验提示不可见");
	expect(errorBox.y).toBeGreaterThanOrEqual(inputBox.y + inputBox.height);
	await input.fill("long-service-name-".repeat(10));
	await expect(input).toHaveAttribute("aria-invalid", "false");
	expect(await field.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test("删除首个启动参数和多余环境变量后保存其余条目", async ({ gui: { page }, workspace: { agentDir } }) => {
	await open(page);
	await mcp(page).getByRole("button", { name: "添加服务", exact: true }).click();
	await form(page).getByLabel("服务名称", { exact: true }).fill("local");
	await form(page).getByLabel("启动程序", { exact: true }).fill("node");
	const add = (name: string) => form(page).getByRole("button", { name, exact: true }).click();
	await add("添加参数");
	await form(page).getByRole("textbox", { name: "启动参数 1", exact: true }).fill("first");
	await add("添加参数");
	await form(page).getByRole("textbox", { name: "启动参数 2", exact: true }).fill("second");
	await form(page).getByRole("button", { name: "删除启动参数 1", exact: true }).click();
	await expect(form(page).getByRole("textbox", { name: "启动参数 1", exact: true })).toHaveValue("second");
	await add("添加环境变量");
	await form(page).getByLabel("环境变量名称 1", { exact: true }).fill("KEY");
	await form(page).getByLabel("环境变量值 1", { exact: true }).fill("${ENV_KEY}");
	await add("添加环境变量");
	await form(page).getByRole("button", { name: "删除环境变量 2", exact: true }).click();
	await settings(page).getByRole("button", { name: "保存", exact: true }).click();
	await expect(settings(page).getByRole("status")).toHaveAccessibleName("已保存");
	const stored = JSON.parse(await readFile(path.join(agentDir, "mcp.json"), "utf8"));
	expect(stored.mcpServers.local).toEqual({ command: "node", args: ["second"], env: { KEY: "${ENV_KEY}" } });
});

test("表单添加本地服务、字段校验、跨分类草稿与无损保存", async ({ gui: { page }, workspace: { agentDir } }) => {
	const file = path.join(agentDir, "mcp.json");
	await open(page);
	const save = settings(page).getByRole("button", { name: "保存", exact: true });
	await expect(mcp(page).getByRole("textbox", { name: "全局 MCP JSON" })).toHaveCount(0);
	await expect(mcp(page).locator(".mcp-server-address")).toHaveText("HTTP · example.com");
	await expect(save).toBeDisabled();
	await mcp(page).getByRole("button", { name: "添加服务", exact: true }).click();
	await form(page).getByLabel("服务名称", { exact: true }).fill("filesystem");
	await mcp(page).getByRole("button", { name: "粘贴启动命令", exact: true }).click();
	await form(page).getByLabel("完整启动命令").fill('npx -y server-package "path with spaces"');
	await mcp(page).getByRole("button", { name: "拆分到表单", exact: true }).click();
	await expect(form(page).getByLabel("启动程序", { exact: true })).toHaveValue("npx");
	await expect(form(page).getByLabel("启动参数 3", { exact: true })).toHaveValue("path with spaces");
	await mcp(page).getByRole("button", { name: "添加环境变量", exact: true }).click();
	await form(page).getByLabel("环境变量名称 1", { exact: true }).fill("TOKEN");
	await form(page).getByLabel("环境变量值 1", { exact: true }).fill("${LOCAL_TOKEN}");
	await expect(form(page).getByLabel("环境变量值 1", { exact: true })).toHaveAttribute("type", "password");
	await mcp(page).getByRole("button", { name: "添加环境变量", exact: true }).click();
	await form(page).getByLabel("环境变量名称 2", { exact: true }).fill("TOKEN");
	await expect(save).toBeDisabled();
	await expect(mcp(page).getByRole("button", { name: "mcp.json", exact: true })).toBeDisabled();
	await mcp(page).getByRole("button", { name: "删除环境变量 2", exact: true }).click();
	await mcp(page).getByRole("button", { name: "高级设置", exact: true }).click();
	await form(page).getByLabel("请求超时", { exact: true }).click();
	await form(page).getByLabel("请求超时", { exact: true }).pressSequentially("1.5");
	await expect(form(page).getByLabel("请求超时", { exact: true })).toHaveValue("1.5");
	await form(page).getByLabel("服务名称", { exact: true }).fill("docs");
	await expect(save).toBeDisabled();
	await form(page).getByLabel("服务名称", { exact: true }).fill("filesystem");
	await selectSettingsCategory(page, "界面外观");
	await selectSettingsCategory(page, "服务集成");
	await expect(form(page).getByLabel("启动程序", { exact: true })).toHaveValue("npx");
	expect(JSON.parse(await readFile(file, "utf8"))).toEqual(original);
	await save.click();
	await expect(save).toBeDisabled();
	await expect(form(page).getByLabel("服务名称", { exact: true })).toHaveValue("filesystem");
	await expect(form(page).getByRole("button", { name: "高级设置", exact: true })).toHaveAttribute("aria-expanded", "true");
	await form(page).getByLabel("服务名称", { exact: true }).fill("unsaved-name");
	const saveStatus = settings(page).locator(".settings-save-status");
	await expect(saveStatus).toHaveAccessibleName("1 个页面未保存");
	await settings(page).getByRole("button", { name: "放弃", exact: true }).click();
	await expect(form(page).getByLabel("服务名称", { exact: true })).toHaveValue("filesystem");
	await expect(form(page).getByRole("button", { name: "高级设置", exact: true })).toHaveAttribute("aria-expanded", "true");
	expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ ...original, mcpServers: { ...original.mcpServers,
		filesystem: { command: "npx", args: ["-y", "server-package", "path with spaces"], env: { TOKEN: "${LOCAL_TOKEN}" }, timeout: 1.5 },
	} });
	await mcp(page).getByRole("button", { name: "编辑 docs", exact: true }).click();
	await expect(form(page).getByLabel("Bearer Token", { exact: true })).toHaveValue("${DOCS_TOKEN}");
	await expect(form(page).getByLabel("Bearer Token", { exact: true })).toHaveAttribute("type", "password");
	await expect(saveStatus).toHaveCount(0);
	await expect(save).toBeDisabled();
	await expect.poll(() => mcp(page).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test("批量导入显式确认替换，复制、删除与放弃都只修改草稿", async ({ gui: { page }, workspace: { agentDir } }) => {
	const file = path.join(agentDir, "mcp.json");
	await open(page);
	await mcp(page).getByRole("button", { name: "导入配置", exact: true }).click();
	await mcp(page).getByLabel("导入 MCP JSON").fill(JSON.stringify({ autoEnableCodemode: true, mcpServers: {
		docs: { url: "https://new.example/mcp", enabled: false }, "docs-copy": { command: "uvx", args: ["server"], enabled: false },
	} }));
	await mcp(page).getByRole("button", { name: "预览导入", exact: true }).click();
	await expect(mcp(page).getByRole("button", { name: "导入到草稿", exact: true })).toBeDisabled();
	await mcp(page).getByRole("switch", { name: "替换 docs", exact: true }).check();
	await mcp(page).getByRole("button", { name: "导入到草稿", exact: true }).click();
	await mcp(page).getByRole("button", { name: "复制服务 docs", exact: true }).click();
	await expect(form(page).getByLabel("服务名称", { exact: true })).toHaveValue("docs-copy-2");
	await mcp(page).getByRole("button", { name: "删除服务 docs-copy", exact: true }).click();
	await mcp(page).getByRole("button", { name: "确认删除服务 docs-copy", exact: true }).click();
	expect(JSON.parse(await readFile(file, "utf8"))).toEqual(original);
	await settings(page).getByRole("button", { name: "放弃", exact: true }).click();
	await expect(mcp(page).getByRole("article")).toHaveCount(1);
	await mcp(page).getByRole("button", { name: "编辑 docs", exact: true }).click();
	await selectSetting(page, "认证方式", "provider");
	await form(page).getByLabel("提供商名称", { exact: true }).fill("provider");
	await form(page).getByLabel("服务地址", { exact: true }).fill("http://example.com/mcp");
	const save = settings(page).getByRole("button", { name: "保存", exact: true });
	await expect(save).toBeDisabled();
	await form(page).getByLabel("服务地址", { exact: true }).fill("https://example.com/mcp");
	await save.click();
	await expect(save).toBeDisabled();
	const saved = JSON.parse(await readFile(file, "utf8"));
	expect(saved.autoEnableCodemode).toBe(false);
	expect(saved.mcpServers.docs).toMatchObject({ auth: { provider: "provider" }, headers: {}, oauth: original.mcpServers.docs.oauth });
});

test("新建远程服务，编辑认证头、OAuth 和有序工具规则", async ({ gui: { page }, workspace: { agentDir } }) => {
	await open(page);
	await mcp(page).getByRole("button", { name: "添加服务", exact: true }).click();
	await form(page).getByLabel("服务名称", { exact: true }).fill("remote");
	await selectSetting(page, "连接方式", "http");
	await form(page).getByLabel("服务地址", { exact: true }).fill("https://remote.example/mcp");
	await mcp(page).getByRole("switch", { name: "remote", exact: true }).uncheck();
	await expect(form(page).getByRole("radiogroup", { name: "认证方式" }).getByRole("radio", { name: "auto", exact: true })).toBeChecked();
	await selectSetting(page, "认证方式", "bearer");
	await form(page).getByLabel("Bearer Token", { exact: true }).fill("${REMOTE_TOKEN}");
	await mcp(page).getByRole("button", { name: "自定义请求头", exact: true }).click();
	await mcp(page).getByRole("button", { name: "添加请求头", exact: true }).click();
	await form(page).getByLabel("请求头名称 1", { exact: true }).fill("X-Region");
	await form(page).getByLabel("请求头值 1", { exact: true }).fill("local");
	await selectSetting(page, "认证方式", "headers");
	await form(page).getByLabel("请求头名称 2", { exact: true }).fill("X-API-Key");
	await form(page).getByLabel("请求头值 2", { exact: true }).fill("${API_KEY}");
	await expect(mcp(page).getByRole("radiogroup", { name: "认证方式", exact: true }).getByRole("radio", { name: "headers", exact: true })).toBeChecked();
	await mcp(page).getByRole("button", { name: "OAuth 高级设置", exact: true }).click();
	await form(page).getByLabel("回调端口", { exact: true }).fill("0");
	const save = settings(page).getByRole("button", { name: "保存", exact: true });
	await expect(save).toBeDisabled();
	await form(page).getByLabel("回调端口", { exact: true }).fill("8765");
	await form(page).getByLabel("客户端密钥", { exact: true }).fill("${CLIENT_SECRET}");
	await mcp(page).getByRole("button", { name: "高级设置", exact: true }).click();
	await mcp(page).getByRole("button", { name: "添加工具规则", exact: true }).click();
	await form(page).getByLabel("工具规则名称 1", { exact: true }).fill("get_*");
	await selectSetting(page, "工具规则方式 1", "deferred");
	await mcp(page).getByRole("button", { name: "添加工具规则", exact: true }).click();
	await form(page).getByLabel("工具规则名称 2", { exact: true }).fill("*");
	await selectSetting(page, "工具规则方式 2", "hidden");
	await mcp(page).getByRole("button", { name: "上移规则 2", exact: true }).click();
	await save.click();
	await expect(settings(page).getByRole("status", { name: "已保存", exact: true })).toBeVisible();
	await expect(save).toBeDisabled();
	const saved = JSON.parse(await readFile(path.join(agentDir, "mcp.json"), "utf8"));
	expect(saved.mcpServers.remote).toEqual({ type: "http", url: "https://remote.example/mcp", enabled: false,
		headers: { "X-Region": "local", "X-API-Key": "${API_KEY}" }, oauth: { callbackPort: 8765, clientSecret: "${CLIENT_SECRET}" },
		toolExposure: { "*": "hidden", "get_*": "deferred" },
	});
	expect(Object.keys(saved.mcpServers.remote.toolExposure)).toEqual(["*", "get_*"]);
});

test("重新添加相同键值不产生修改，切换视图保留 JSON 原文", async ({ gui: { page }, workspace: { agentDir } }) => {
	const content = '{ "mcpServers": { "local": { "command": "node", "env": { "KEY": "value" } } } }';
	await writeFile(path.join(agentDir, "mcp.json"), content);
	await open(page);
	await mcp(page).getByRole("button", { name: "编辑 local", exact: true }).click();
	await form(page).getByRole("button", { name: "删除环境变量 1", exact: true }).click();
	await form(page).getByRole("button", { name: "添加环境变量", exact: true }).click();
	await form(page).getByLabel("环境变量名称 1", { exact: true }).fill("KEY");
	await form(page).getByLabel("环境变量值 1", { exact: true }).fill("value");
	await expect(settings(page).getByRole("button", { name: "保存", exact: true })).toBeDisabled();
	await mcp(page).getByRole("button", { name: "mcp.json", exact: true }).click();
	await expect(mcp(page).getByLabel("全局 MCP JSON", { exact: true })).toHaveText(content);
});

test("导入替换已展开的服务时重新初始化认证编辑模式", async ({ gui: { page }, workspace: { agentDir } }) => {
	await writeFile(path.join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: {
		docs: { url: "https://example.com/mcp", enabled: false, headers: { "X-API-Key": "old" } },
	} }));
	await open(page);
	await mcp(page).getByRole("button", { name: "编辑 docs", exact: true }).click();
	await expect(form(page).getByRole("radiogroup", { name: "认证方式", exact: true }).getByRole("radio", { name: "headers", exact: true })).toBeChecked();
	await mcp(page).getByRole("button", { name: "导入配置", exact: true }).click();
	await mcp(page).getByLabel("导入 MCP JSON").fill(JSON.stringify({ mcpServers: {
		docs: { url: "https://example.com/mcp", enabled: false, headers: { Authorization: "Bearer new-token" } },
	} }));
	await mcp(page).getByRole("button", { name: "预览导入", exact: true }).click();
	await mcp(page).getByRole("switch", { name: "替换 docs", exact: true }).check();
	await mcp(page).getByRole("button", { name: "导入到草稿", exact: true }).click();
	await expect(form(page).getByRole("radiogroup", { name: "认证方式", exact: true }).getByRole("radio", { name: "bearer", exact: true })).toBeChecked();
	await expect(form(page).getByLabel("Bearer Token", { exact: true })).toHaveValue("new-token");
});

test("JSON 与表单使用相同校验，空文本不能绕过保存检查", async ({ gui: { page } }) => {
	await open(page);
	await mcp(page).getByRole("button", { name: "mcp.json", exact: true }).click();
	const source = mcp(page).getByLabel("全局 MCP JSON", { exact: true });
	const save = settings(page).getByRole("button", { name: "保存", exact: true });
	await source.fill(JSON.stringify({ mcpServers: { docs: {
		url: "https://example.com", headers: { Authorization: "one", authorization: "two" },
	} } }));
	await expect(save).toBeDisabled();
	await expect(mcp(page).getByRole("alert")).toContainText("不区分大小写");
	await mcp(page).getByRole("button", { name: "表单", exact: true }).click();
	await expect(save).toBeDisabled();
	await mcp(page).getByRole("button", { name: "编辑 docs", exact: true }).click();
	await expect(form(page).getByRole("alert").first()).toContainText("不区分大小写");
	await mcp(page).getByRole("button", { name: "mcp.json", exact: true }).click();
	await source.fill("");
	await expect(save).toBeDisabled();
	await expect(mcp(page).getByRole("button", { name: "表单", exact: true })).toBeDisabled();
	await expect(mcp(page).getByRole("alert")).toContainText("请使用 {} 清空配置");
	await source.fill("{}");
	await save.click();
	await expect(save).toBeDisabled();
	await expect(source).toHaveText("{}");
});

test("Bash 路径失焦后提示未找到，仍可保存、放弃修改并重新读取", async ({ gui: { page } }) => {
	await open(page);
	await selectSettingsCategory(page, "工具调用");
	const section = settings(page).getByRole("region", { name: "终端环境", exact: true });
	const bash = section.getByLabel("Bash 路径", { exact: true });
	await bash.fill("missing-opi-bash");
	await expect(section).not.toContainText("未找到");
	await bash.blur();
	await expect(section).toContainText("未找到");
	const save = settings(page).getByRole("button", { name: "保存", exact: true });
	await save.click();
	await expect(save).toBeDisabled();
	await section.getByRole("button", { name: "shell-tools.jsonc", exact: true }).click();
	const source = settings(page).getByLabel("shellTools 全局 JSONC", { exact: true });
	await source.fill("{}");
	await settings(page).getByRole("button", { name: "放弃", exact: true }).click();
	await expect(source).toContainText("missing-opi-bash");
	await settings(page).getByRole("button", { name: "关闭面板", exact: true }).click();
	await page.reload();
	await open(page);
	await selectSettingsCategory(page, "工具调用");
	await expect(bash).toHaveValue("missing-opi-bash");
	await expect(section).toContainText("未找到");
	await expect(save).toBeDisabled();
	await bash.clear();
	await bash.blur();
	await expect(section).not.toContainText("未找到");
	await expect(save).toBeEnabled();
});

test("损坏 JSON 可修复，外部修改冲突不丢失表单草稿", async ({ gui: { page }, workspace: { agentDir } }) => {
	const file = path.join(agentDir, "mcp.json");
	await writeFile(file, "{");
	await open(page);
	const source = mcp(page).getByLabel("全局 MCP JSON", { exact: true });
	await expect(source).toHaveText("{");
	await source.fill(JSON.stringify(original));
	await mcp(page).getByRole("button", { name: "表单", exact: true }).click();
	await mcp(page).getByRole("button", { name: "编辑 docs", exact: true }).click();
	await form(page).getByLabel("服务地址", { exact: true }).fill("https://edited.example/mcp");
	await writeFile(file, "{}");
	await settings(page).getByRole("button", { name: "保存", exact: true }).click();
	await expect(settings(page).locator(".settings-actions").getByRole("alert")).toContainText("未保存");
	await expect(form(page).getByLabel("服务地址", { exact: true })).toHaveValue("https://edited.example/mcp");
	expect(await readFile(file, "utf8")).toBe("{}");
	await mcp(page).getByRole("button", { name: "mcp.json", exact: true }).click();
	await expect(source).toHaveText(/edited\.example/);
	await settings(page).getByRole("button", { name: "放弃", exact: true }).click();
	await expect(source).toHaveText("{");
	expect(await readFile(file, "utf8")).toBe("{}");
});
