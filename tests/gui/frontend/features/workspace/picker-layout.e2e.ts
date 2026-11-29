import path from "node:path";
import { test, expect } from "../../../helpers/fixture.ts";
import { storeSession } from "../../../helpers/session-fixture.ts";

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

test("取消 SSH 连接表单不切换工作区，重新打开时清空输入", async ({ gui: { page }, workspace: { cwd } }, info) => {
	if (info.project.name === "phone") await page.getByRole("button", { name: "菜单", exact: true }).click();
	const picker = page.getByRole("combobox", { name: "工作区", exact: true });
	const openForm = async () => {
		await picker.click();
		await page.getByRole("radio", { name: "远程", exact: true }).click();
		await page.getByRole("button", { name: "连接 SSH 工作区…" }).click();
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
