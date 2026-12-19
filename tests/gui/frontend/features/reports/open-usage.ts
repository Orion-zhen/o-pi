import type { Page } from "@playwright/test";
import type { ClientQuery } from "../../../../../src/protocol/queries.ts";
import type { UsageSnapshot } from "../../../../../src/harness/models/usage/types.ts";

export async function openUsage(page: Page, usage: UsageSnapshot) {
	await page.route("**/api/query", route => {
		const { value } = route.request().postDataJSON() as { value: ClientQuery };
		return value.query === "usage" ? route.fulfill({ json: usage }) : route.fallback();
	});
	const menu = page.getByRole("button", { name: "菜单", exact: true });
	if (await menu.isVisible()) await menu.click();
	await page.getByRole("button", { name: "用量情况", exact: true }).click();
}
