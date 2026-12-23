import { type Page } from "@playwright/test";

export async function selectSetting(page: Page, name: string, option: string) {
	const select = page.getByRole("combobox", { name, exact: true });
	const group = page.getByRole("radiogroup", { name, exact: true });
	await select.or(group).waitFor();
	if (await group.count()) {
		await group.getByRole("radio", { name: option, exact: true }).check();
		return;
	}
	await select.click();
	await page.getByRole("option", { name: option, exact: true }).click();
}

export const settingsDialog = (page: Page) => page.getByRole("dialog", { name: "设置", exact: true });

export async function openSettings(page: Page, category?: string) {
	const button = page.getByRole("button", { name: "设置", exact: true });
	const menu = page.getByRole("button", { name: "菜单", exact: true });
	await button.or(menu).waitFor();
	if (!await button.isVisible()) await menu.click();
	await button.click();
	if (category) await selectSettingsCategory(page, category);
	return settingsDialog(page);
}

export function settingsCategoryPanel(page: Page, label: string) {
	const dialog = settingsDialog(page);
	return dialog.getByRole("tabpanel", { name: label, exact: true }).or(dialog.getByRole("region", { name: `设置：${label}`, exact: true }));
}

export async function selectSettingsCategory(page: Page, label: string) {
	const dialog = settingsDialog(page);
	const back = dialog.getByRole("button", { name: "返回设置分类" });
	const row = dialog.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: label, exact: true });
	const target = dialog.getByRole("tab", { name: label, exact: true }).or(row);
	await target.or(back).waitFor();
	if (await back.isVisible()) await back.click();
	await target.click();
}
