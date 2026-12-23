import { writeFile } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "../../../helpers/fixture.ts";
import { openSettings } from "../../../helpers/settings-steps.ts";

test("删除存储期间 Escape 和遮罩不能关闭确认框，完成后焦点回到分组", async ({ gui: { page }, workspace: { agentDir } }) => {
	await writeFile(path.join(agentDir, "mcp.log.1"), "旧日志");
	const settings = await openSettings(page, "存储管理");
	const group = settings.getByRole("button", { name: /^SDK 日志/ });
	await group.click();
	await settings.getByRole("button", { name: "删除 mcp.log.1" }).click();
	const dialog = page.getByRole("dialog", { name: "删除SDK 日志？" });
	await dialog.getByRole("checkbox").click();
	const finish = Promise.withResolvers<void>();
	await page.route("**/api/action", async route => {
		if (route.request().postDataJSON().value.action === "removeStorage") await finish.promise;
		await route.continue();
	});
	try {
		await dialog.getByRole("button", { name: "确认删除" }).click();
		await expect(dialog.getByRole("button", { name: "正在删除…" })).toBeDisabled();
		await page.keyboard.press("Escape");
		await page.mouse.click(2, 2);
		await expect(dialog).toBeVisible();
	} finally { finish.resolve(); }
	await expect(dialog).toBeHidden();
	await expect(settings.getByText("清理完成")).toBeVisible();
	await expect(group).toBeFocused();
});
