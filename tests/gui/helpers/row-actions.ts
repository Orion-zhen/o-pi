import type { Locator } from "@playwright/test";

export async function clickRowAction(button: Locator) {
	await button.locator("..").locator("..").hover();
	await button.click();
}
