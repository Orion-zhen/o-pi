import { test, expect } from "../../../helpers/fixture.ts";

test("新版本通知在悬停时暂停，移开后自动消失", async ({ gui: { page } }) => {
	await page.route("**/api/query", async (route) => {
		const { value } = route.request().postDataJSON();
		if (value.query === "availableVersion") return route.fulfill({ json: "99.0.0" });
		await route.continue();
	});
	await page.reload();
	const available = page.locator(".toast").filter({ hasText: "opi v99.0.0 可用" });
	await expect(available).toBeVisible();
	await available.hover();
	await expect(available.locator(".toast-countdown")).toHaveCSS("animation-play-state", "paused");
	await page.mouse.move(0, 0);
	await expect(available).toHaveCount(0);
});
