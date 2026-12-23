import { _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { cp } from "node:fs/promises";
import path from "node:path";
import { test as base, expect } from "../gui/helpers/workspace.ts";

export const test = base.extend<{ gui: { app: ElectronApplication; page: Page } }>({
	gui: async ({ workspace: { home, cwd, env }, viewport }, use) => {
		const entry = path.join(home, "desktop-app");
		await cp(path.resolve("dist/desktop/app"), entry, { recursive: true });
		const app = await electron.launch({ args: [entry, "--no-sandbox", "--workspace", cwd], cwd, env, acceptDownloads: true });
		try {
			const page = await app.firstWindow();
			if (viewport) await page.setViewportSize(viewport);
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(error.message));
			await expect(page.locator(".workspace-select").first()).toContainText(path.basename(cwd));
			await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible();
			await use({ app, page });
			expect(errors).toEqual([]);
		} finally {
			try {
				// 失败时可能留下未保存草稿，销毁窗口以跳过 beforeunload。
				await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); });
			} finally { await app.close(); }
		}
	},
});
export { expect };

export async function sendPrompt(page: Page, text: string) {
	const editor = page.getByRole("textbox", { name: "消息", exact: true });
	await editor.fill(text);
	await editor.press("ControlOrMeta+Enter");
}
