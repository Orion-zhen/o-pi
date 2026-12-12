import { expect, test } from "@playwright/test";
import { sessionSnapshot } from "../../../helpers/snapshot-fixture.ts";
import { replayTranscript } from "../../helpers/transcript-live-fixture.ts";

test("用键盘跳到历史列表末尾，返回列表后打开该会话", async ({ page }, info) => {
	const channel = await replayTranscript(page, sessionSnapshot());
	try {
		const sessions = Array.from({ length: 80 }, (_, i) => ({ title: `会话 ${i}`, cwd: "/fixture", path: `/fixture/${i}.jsonl`, modified: new Date(80 - i).toISOString() }));
		channel.accept({ type: "sessions", value: sessions });
		if (info.project.name === "phone") await page.getByRole("button", { name: "菜单", exact: true }).click();
		const list = page.getByRole("region", { name: "历史会话" });
		const last = list.getByRole("button", { name: "会话 79", exact: true });
		await expect(list.getByRole("button", { name: "会话 0", exact: true })).toBeVisible();
		await list.getByRole("button", { name: "刷新会话" }).press("Tab");
		await page.keyboard.press("End");
		await expect(last).toBeFocused();
		await expect(last).toBeInViewport();
		await page.keyboard.press("Tab");
		await expect(list.locator(":focus")).toHaveCount(0);
		await page.keyboard.press("Shift+Tab");
		await expect(last).toBeFocused();
		const opening = page.waitForRequest(request => request.url().endsWith("/api/action") && request.postDataJSON().value.action === "openSession");
		await page.keyboard.press("Enter");
		expect((await opening).postDataJSON().value.path).toBe("/fixture/79.jsonl");
	} finally { channel.close(); }
});

test("会话树按显示顺序上下导航，跳到虚拟列表末尾后仍能返回", async ({ page }) => {
	const snapshot = sessionSnapshot();
	for (let i = 0; i < 120; i++) {
		const id = `entry-${i}`;
		snapshot.entries.push({ type: "message", id, parentId: snapshot.leafId, timestamp: new Date(i).toISOString(), label: undefined,
			messages: [{ role: "user", content: `消息 ${i}`, timestamp: i }] });
		snapshot.leafId = id;
	}
	const channel = await replayTranscript(page, snapshot);
	try {
		const open = page.getByRole("button", { name: "展开会话信息", exact: true });
		if (await open.isVisible()) await open.click();
		const tree = page.getByRole("list", { name: "会话消息树" });
		const entry = (i: number) => tree.getByRole("button", { name: `定位消息 entry-${i}`, exact: true });
		await entry(0).press("ArrowDown");
		await expect(entry(1)).toBeFocused();
		await page.keyboard.press("ArrowUp");
		await expect(entry(0)).toBeFocused();
		await page.keyboard.press("End");
		await expect(entry(119)).toBeFocused();
		await expect(entry(119)).toBeInViewport();
		await page.keyboard.press("ArrowUp");
		await expect(entry(118)).toBeFocused();
	} finally { channel.close(); }
});

test("展开目录浏览文件，从变更列表引用路径到消息", async ({ page }, info) => {
	const channel = await replayTranscript(page, sessionSnapshot());
	try {
		const path = "src/app.ts";
		await page.route("**/api/query", async route => {
			const { value } = route.request().postDataJSON();
			if (value.query === "workspaceFiles") await route.fulfill({ json: value.path ? [{ path, name: "app.ts", kind: "file" }] : [{ path: "src", name: "src", kind: "directory" }] });
			else if (value.query === "workspaceGit") await route.fulfill({ json: { branch: "main", ignored: [], changes: [{ path, status: "M" }] } });
			else await route.fallback();
		});
		if (info.project.name === "phone") {
			await page.getByRole("button", { name: "菜单", exact: true }).click();
			await page.locator(".mobile-sidebar .workbench-pane-tabs").getByRole("button", { name: "文件", exact: true }).click();
		}
		await page.getByRole("button", { name: "刷新文件", exact: true }).click();
		const tree = page.getByRole("tree", { name: "工作区文件" });
		await tree.getByRole("treeitem", { name: "src", exact: true }).press("ArrowRight");
		const file = tree.getByRole("treeitem", { name: path, exact: true });
		await expect(file).toBeVisible();
		await page.keyboard.press("ArrowRight");
		await expect(file).toBeFocused();
		await page.getByRole("button", { name: "显示文件变更", exact: true }).click();
		await page.getByRole("list", { name: "工作区变更" }).getByRole("button", { name: path, exact: true }).press("Shift+F10");
		await expect(page.getByRole("menuitem", { name: "复制路径" })).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(page.getByRole("menuitem", { name: "引用路径" })).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(page.getByRole("textbox", { name: "消息", exact: true })).toHaveValue(`@${path} `);
	} finally { channel.close(); }
});
