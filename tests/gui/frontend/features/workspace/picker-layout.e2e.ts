import { writeFile } from "node:fs/promises";
import path from "node:path";
import { formatRemoteLocation, type RemoteTarget } from "../../../../../src/harness/workspace/remote/connections/target.ts";
import { prepareRemoteSessionDir } from "../../../../../src/harness/workspace/remote/session-state/directory.ts";
import { test, expect } from "../../../helpers/fixture.ts";
import { storeSession } from "../../../../helpers/session-fixture.ts";

async function storeRemoteHistory(agentDir: string, target: RemoteTarget) {
	const cwd = await prepareRemoteSessionDir(agentDir, target);
	await writeFile(path.join(cwd, "history.jsonl"), JSON.stringify({ type: "session", version: 3, cwd, id: "history", timestamp: new Date().toISOString() }) + "\n");
}

test("长路径在工作区列表中完整可读，并可切换到该工作区", async ({ gui: { page }, workspace: { home, agentDir } }, info) => {
	const longPath = path.join(home, "projects", "workspacepath".repeat(10));
	await storeSession({ cwd: longPath, agentDir, provider: "gui-test" });
	const phone = info.project.name === "phone";
	if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click();
	const picker = page.getByRole("combobox", { name: "工作区", exact: true });
	await picker.click();
	const option = page.getByRole("option", { name: longPath, exact: true });
	const label = option.locator(".workspace-option-path");
	await expect(label).toBeInViewport({ ratio: 1 });
	await expect.poll(() => label.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	await option.click();
	if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click();
	await expect(picker).toHaveAccessibleDescription(longPath);
});

test("远程工作区按来源显示连续路径，面板自适应宽度且窄屏长路径换行", async ({ gui: { page }, workspace: { agentDir } }, info) => {
	const parent = `/srv/${"project".repeat(9)}`;
	const targets: RemoteTarget[] = [
		{ protocol: "ssh", authority: "devbox", path: "/opt/o-pi" },
		{ protocol: "ssh", authority: "devbox", path: `${parent}/o-pi` },
		{ protocol: "ssh", authority: "buildbox", path: "C:\\repos\\o-pi" },
		{ protocol: "container", authority: "podman@dev", path: "/app" },
	];
	if (process.platform === "win32") targets.push({ protocol: "wsl", authority: "devbox", path: "/opt/o-pi" });
	await Promise.all(targets.map(target => storeRemoteHistory(agentDir, target)));
	if (info.project.name === "phone") await page.getByRole("button", { name: "菜单", exact: true }).click();
	await page.getByRole("combobox", { name: "工作区", exact: true }).click();
	await page.getByRole("radio", { name: "远程", exact: true }).click();
	const list = page.getByRole("listbox", { name: "工作区列表" });
	for (const target of targets) {
		const protocol = target.protocol === "container" ? "容器" : target.protocol.toUpperCase();
		const group = list.getByRole("group", { name: `${protocol} ${target.authority}`, exact: true });
		await expect(group.getByText(target.authority, { exact: true })).toBeVisible();
		await expect(group.getByText(protocol, { exact: true })).toHaveCount(1);
		const row = group.getByRole("option", { name: formatRemoteLocation(target), exact: true });
		const label = row.locator(".workspace-option-path");
		await expect(label).toHaveText(target.path);
		await expect(label).toBeInViewport({ ratio: 1 });
		await expect.poll(() => label.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
		const wraps = info.project.name === "phone" && target.path === `${parent}/o-pi`;
		await expect.poll(() => label.evaluate(el => el.clientHeight > 1.5 * parseFloat(getComputedStyle(el).lineHeight))).toBe(wraps);
	}
	const panelWidth = () => page.locator(".workspace-options").evaluate(el => el.clientWidth);
	const wide = await panelWidth();
	const longWorkspace = `ssh://devbox${parent}/o-pi`;
	await list.getByRole("option", { name: longWorkspace, exact: true }).focus();
	await list.getByRole("button", { name: `移除工作区 ${longWorkspace}`, exact: true }).click();
	await list.getByRole("button", { name: `确认移除工作区 ${longWorkspace}`, exact: true }).click();
	await expect(list.getByRole("option", { name: longWorkspace, exact: true })).toHaveCount(0);
	await expect.poll(panelWidth).toBeLessThan(wide);
});

test("从连接表单返回远程列表时保留筛选、滚动位置和键盘焦点", async ({ gui: { page }, workspace: { agentDir } }, info) => {
	await Promise.all(Array.from({ length: 24 }, (_, i) => storeRemoteHistory(agentDir, { protocol: "ssh", authority: "devbox", path: `/repo/app-${i}` })));
	if (info.project.name === "phone") await page.getByRole("button", { name: "菜单", exact: true }).click();
	await page.getByRole("combobox", { name: "工作区", exact: true }).click();
	await page.getByRole("radio", { name: "远程", exact: true }).click();
	const menu = page.locator(".workspace-options");
	const search = menu.getByRole("textbox", { name: "筛选工作区" });
	await search.fill("app-");
	await expect(menu.getByRole("option")).toHaveCount(24);
	const viewport = menu.locator("[data-list-scroll]").filter({ has: page.getByRole("group", { name: "SSH devbox", exact: true }) });
	await expect.poll(() => viewport.evaluate(el => { el.scrollTop = 100; return el.scrollTop; })).toBe(100);
	const add = menu.getByRole("button", { name: "连接远程工作区", exact: true });
	await add.click();
	await expect(menu.getByRole("heading", { name: "连接远程工作区" })).toBeVisible();
	await menu.getByRole("button", { name: "返回" }).click();
	await expect(add).toBeFocused();
	await expect(search).toHaveValue("app-");
	await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBe(100);
});

test("取消 SSH 连接表单不切换工作区，重新打开时清空输入", async ({ gui: { page }, workspace: { cwd } }, info) => {
	if (info.project.name === "phone") await page.getByRole("button", { name: "菜单", exact: true }).click();
	const picker = page.getByRole("combobox", { name: "工作区", exact: true });
	const openForm = async () => {
		await picker.click();
		await page.getByRole("radio", { name: "远程", exact: true }).click();
		await page.getByRole("button", { name: "连接远程工作区", exact: true }).click();
	};
	await openForm();
	const host = page.getByRole("textbox", { name: "主机名" });
	await host.fill("devbox");
	await host.press("Escape");
	await expect(picker).toBeFocused();
	await expect(picker).toHaveAccessibleDescription(cwd);
	await openForm();
	await expect(host).toHaveValue("");
});
