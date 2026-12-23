import { test, expect } from "../../../helpers/fixture.ts";
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { clickRowAction } from "../../../helpers/row-actions.ts";

test.beforeEach(async ({ workspace: { cwd } }) => {
	const git = (...args: string[]) => promisify(execFile)("git", args, { cwd });
	await git("init", "-b", "main");
	await git("config", "user.name", "GUI Test");
	await git("config", "user.email", "gui@example.invalid");
	await mkdir(path.join(cwd, "src"));
	await writeFile(path.join(cwd, "src", "main.ts"), "export const answer = 1;\n");
	await writeFile(path.join(cwd, "deleted.txt"), "deleted content\n");
	await git("add", ".");
	await git("commit", "-m", "initial");
	await writeFile(path.join(cwd, "src", "main.ts"), "export const answer = 42;\n");
	await rm(path.join(cwd, "deleted.txt"));
	await writeFile(path.join(cwd, "引用 空格.md"), "# 项目\n");
});

test("折叠父目录后不刷新隐藏后代，重新展开读取外部修改", async ({ gui: { page }, workspace: { cwd } }, info) => {
	await mkdir(path.join(cwd, "src", "deep"));
	await writeFile(path.join(cwd, "src", "deep", "first.ts"), "first\n");
	const phone = info.project.name === "phone";
	if (phone) {
		await page.getByRole("button", { name: "菜单", exact: true }).click();
		await page.locator(".mobile-sidebar .workbench-pane-tabs").getByRole("button", { name: "文件", exact: true }).click();
	}
	const navigation = page.locator(phone ? ".mobile-sidebar" : ".sidebar");
	const tree = navigation.getByRole("tree", { name: "工作区文件", exact: true });
	const src = tree.getByRole("treeitem", { name: "src", exact: true });
	await src.click();
	await tree.getByRole("treeitem", { name: "src/deep", exact: true }).click();
	await expect(tree.getByRole("treeitem", { name: "src/deep/first.ts", exact: true })).toBeVisible();
	await src.click();
	await expect(src).toHaveAttribute("aria-expanded", "false");
	const paths: unknown[] = [];
	await page.route("**/api/query", async (route) => {
		const body: unknown = route.request().postDataJSON().value;
		if (typeof body === "object" && body !== null && "query" in body && body.query === "workspaceFiles" && "path" in body) paths.push(body.path);
		await route.continue();
	});
	const response = page.waitForResponse((response) => {
		if (!response.url().endsWith("/api/query")) return false;
		const body: unknown = response.request().postDataJSON().value;
		return typeof body === "object" && body !== null && "query" in body && body.query === "workspaceFiles";
	});
	await navigation.getByRole("button", { name: "刷新文件", exact: true }).click();
	await response;
	expect(paths).toEqual([""]);
	await writeFile(path.join(cwd, "src", "deep", "external.ts"), "external change\n");
	await src.click();
	await expect(tree.getByRole("treeitem", { name: "src/deep/external.ts", exact: true })).toBeVisible();
	expect(paths).toContain("src/deep");
});

test("展开和折叠大目录后仍可键盘导航，重新展开可见文件", async ({ gui: { page }, workspace: { cwd } }, info) => {
	await Promise.all(Array.from({ length: 120 }, (_, index) => writeFile(path.join(cwd, "src", `item-${String(index).padStart(3, "0")}.ts`), "export {};\n")));
	const phone = info.project.name === "phone";
	if (phone) {
		await page.getByRole("button", { name: "菜单", exact: true }).click();
		await page.locator(".mobile-sidebar .workbench-pane-tabs").getByRole("button", { name: "文件", exact: true }).click();
	}
	const navigation = page.locator(phone ? ".mobile-sidebar" : ".sidebar");
	const tree = navigation.getByRole("tree", { name: "工作区文件", exact: true });
	const src = tree.getByRole("treeitem", { name: "src", exact: true });
	await src.focus();
	for (let attempt = 0; attempt < 2; attempt++) {
		await src.press("ArrowRight");
		await expect(src).toBeFocused();
		await expect(tree.getByRole("treeitem", { name: "src/item-000.ts", exact: true })).toBeVisible();
		expect(await tree.getByRole("treeitem").count()).toBeLessThan(80);
		await src.press("ArrowDown");
		const first = tree.getByRole("treeitem", { name: "src/item-000.ts", exact: true });
		await expect(first).toBeFocused();
		await first.press("ArrowLeft");
		await src.press("ArrowLeft");
		await expect(src).toBeFocused();
		await expect(tree.getByRole("treeitem", { name: "src/item-000.ts", exact: true })).toHaveCount(0);
		await src.press("End");
		const last = tree.getByRole("treeitem", { name: "引用 空格.md", exact: true });
		await expect(last).toBeFocused();
		await expect(last).toBeInViewport();
		await last.press("Home");
		await expect(src).toBeFocused();
	}
});

test("折叠文件区后仍保留与展开时同位置的分割线", async ({ gui: { page } }, info) => {
	const phone = info.project.name === "phone";
	if (phone) {
		await page.getByRole("button", { name: "菜单", exact: true }).click();
		await page.locator(".mobile-sidebar .workbench-pane-tabs").getByRole("button", { name: "文件", exact: true }).click();
	}
	const navigation = page.locator(phone ? ".mobile-sidebar" : ".sidebar");
	const heading = navigation.locator(".workspace-files-heading");
	const separator = navigation.getByRole("separator", { name: "调整会话与文件区域", exact: true });
	const dividerWidth = () => heading.evaluate((element) => getComputedStyle(element).borderTopWidth);
	const expectDivider = (width: string) => expect.poll(dividerWidth).toBe(width);
	if (phone) {
		await expect(separator).toBeHidden();
		await expectDivider("1px");
		return;
	}
	await expect(separator).toBeVisible();
	await expectDivider("0px");
	await navigation.getByRole("button", { name: "收起文件区", exact: true }).click();
	await expect(separator).toBeHidden();
	await expectDivider("1px");
	await navigation.getByRole("button", { name: "展开文件区", exact: true }).click();
	await expect(separator).toBeVisible();
	await expectDivider("0px");
});

test("从宽屏缩至双栏，引用预览文件后返回草稿继续输入", async ({ gui: { page } }, info) => {
	test.skip(info.project.name !== "desktop");
	const editor = page.getByRole("textbox", { name: "消息", exact: true });
	await editor.fill("检查 ");
	await page.setViewportSize({ width: 980, height: 800 });
	await expect(page.getByRole("button", { name: "展开会话信息" })).toBeVisible();
	await page.getByRole("treeitem", { name: "引用 空格.md", exact: true }).click();
	const preview = page.getByRole("complementary", { name: "会话信息" });
	await preview.getByRole("button", { name: "引用文件", exact: true }).click();
	await expect(editor).toHaveValue('检查 @"引用 空格.md" ');
	await expect(editor).toBeFocused();
	await expect(preview).toHaveCount(0);
});

test("浏览文件、读取 Git 差异并引用路径", async ({ gui: { page } }, info) => {
	const phone = info.project.name === "phone";
	const openFiles = async () => {
		if (phone) {
			await page.getByRole("button", { name: "菜单", exact: true }).click();
			await page.locator(".mobile-sidebar .workbench-pane-tabs").getByRole("button", { name: "文件", exact: true }).click();
		}
	};
	await openFiles();
	const navigation = page.locator(phone ? ".mobile-sidebar" : ".sidebar");
	const tree = navigation.getByRole("tree", { name: "工作区文件", exact: true });
	await tree.getByRole("treeitem", { name: "src", exact: true }).click();
	await tree.getByRole("treeitem", { name: "src/main.ts", exact: true }).click();
	const preview = page.getByRole("complementary", { name: "会话信息", exact: true });
	await expect(preview.locator(".diff-code-delete")).toContainText("export const answer = 1;");
	await expect(preview.locator(".diff-code-insert")).toContainText("export const answer = 42;");
	await preview.getByRole("radio", { name: "内容", exact: true }).click();
	await expect(preview.getByLabel("文件内容", { exact: true })).toHaveText("export const answer = 42;\n");
	await expect(preview.locator(".diff-code-delete")).toHaveCount(0);
	if (phone) await preview.getByRole("button", { name: "收起会话信息" }).click();
	await openFiles();
	await navigation.getByRole("button", { name: "显示文件变更", exact: true }).click();
	const changes = navigation.getByRole("list", { name: "工作区变更", exact: true });
	await expect(changes.getByRole("button", { name: "deleted.txt", exact: true })).toBeVisible();
	await clickRowAction(changes.getByRole("button", { name: "引用路径 引用 空格.md", exact: true }));
	await expect(page.getByRole("textbox", { name: "消息", exact: true })).toHaveValue('@"引用 空格.md" ');
	await expect(page.locator(".message.user")).toHaveCount(0);
});
