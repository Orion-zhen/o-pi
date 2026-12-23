import type { Page } from "@playwright/test";

export async function openFile(page: Page, name: string, phone: boolean) {
	const navigation = page.locator(phone ? ".mobile-sidebar" : ".sidebar");
	if (phone) {
		const back = page.getByRole("button", { name: "收起会话信息", exact: true });
		if (await back.isVisible()) await back.click();
		await page.getByRole("button", { name: "菜单", exact: true }).click();
		await navigation.locator(".workbench-pane-tabs").getByRole("button", { name: "文件", exact: true }).click();
	}
	await navigation.getByRole("button", { name: "刷新文件", exact: true }).click();
	await navigation.getByRole("treeitem", { name, exact: true }).click();
}
