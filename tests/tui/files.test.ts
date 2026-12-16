import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { expect, it } from "vitest";
import { createWorkspaceRepository, execGit } from "../helpers/git.ts";
import { click, cwd, reply, screen, shown, start, terminal, ui } from "./helpers.ts";

it("点击顶栏路径或 Git 分支直接打开并聚焦文件面板", async () => {
	await createWorkspaceRepository(cwd);
	await start();
	await shown("main");
	for (const label of ["project", "main"]) {
		await click(label);
		await shown("src/");
		expect(ui.hasOverlay()).toBe(false);
		terminal.input("/");
		await shown("搜索文件路径");
		terminal.input("\x02");
		await expect.poll(() => screen()[0]).not.toContain("统计");
	}
});

it("从文件树预览代码，搜索行，返回后保留目录和选中项，引用插入草稿", async () => {
	await mkdir(join(cwd, "source"));
	await writeFile(join(cwd, "source/a b.ts"), "export const value = 42;\n" + "// line\n".repeat(60) + "// target here\n");
	await start();
	terminal.type("请检查");
	await click("文件");
	await click("source/");
	await click("a b.ts");
	await shown("export const value = 42;");
	terminal.type("/55");
	await shown("0/0");
	terminal.input("\x1b");
	terminal.type("/target");
	await shown("target here");
	terminal.input("\x1b");
	terminal.input("\x1b");
	await expect.poll(() => ui.hasOverlay()).toBe(false);
	terminal.type("/missing");
	await shown("无匹配项");
	terminal.input("\x1b");
	await click("会话");
	await click("文件");
	await shown("a b.ts");
	terminal.input("@");
	await shown('请检查 @"source/a b.ts"');
});

it("窄屏用 /files 搜索未展开的路径，预览返回搜索结果，从预览引用并关闭浮窗", async () => {
	terminal.resize(76);
	await mkdir(join(cwd, "lib"));
	await writeFile(join(cwd, "lib/feature.ts"), "const found = true;\n");
	await start();
	// 同批输入应交给刚打开的文件面板。
	terminal.type("/files\r/lft");
	await shown("lib/feature.ts");
	terminal.input("\r");
	await shown("const found = true;");
	terminal.input("\x1b");
	await shown("退出搜索");
	terminal.input("\r");
	await shown("const found = true;");
	terminal.input("@");
	await shown("@lib/feature.ts");
	expect(ui.hasOverlay()).toBe(false);
});

it("文件搜索词清空期间工作区刷新，继续搜索能找到新文件", async () => {
	await mkdir(join(cwd, "lib"));
	await writeFile(join(cwd, "lib/old.ts"), "");
	const pending = Promise.withResolvers<{ text: string }>();
	reply.mockReturnValueOnce(pending.promise);
	await start();
	terminal.type("开始\r");
	try {
		await shown("运行中");
		await click("文件");
		terminal.type("/old");
		await shown("lib/old.ts");
		terminal.input("\x15");
		await shown("搜索文件路径");
		await writeFile(join(cwd, "lib/new.ts"), "");
	} finally { pending.resolve({ text: "完成" }); }
	await shown("就绪");
	terminal.type("new");
	await shown("lib/new.ts");
	terminal.input("@");
	await shown("@lib/new.ts");
});

it("Git 变更中默认查看差异，切换原文，查看删除文件和部分暂存的文件", async () => {
	await createWorkspaceRepository(cwd);
	await writeFile(join(cwd, "src/修改.ts"), "staged version\n");
	await execGit(cwd, ["add", "src/修改.ts"]);
	await writeFile(join(cwd, "src/修改.ts"), "working version\n");
	await rm(join(cwd, "docs"), { recursive: true });
	await start();
	await click("文件");
	await shown("src/");
	terminal.input("\x07");
	await shown("部分暂存 M src/修改.ts");
	await click("src/修改.ts");
	await shown("+staged version");
	await shown("+working version");
	terminal.input("d");
	await expect.poll(() => screen().join("\n")).not.toContain("+staged version");
	await shown("working version");
	terminal.input("\x1b");
	await click("docs/deleted.md");
	await shown("-delete this");
	terminal.input("\x1b");
	terminal.input("\x07");
	await click("docs/");
	await shown("deleted.md");
});

it("搜索 Git 工作区只列出匹配的非忽略文件，长路径保留文件名，切换视图后仍可引用选中项", async () => {
	await createWorkspaceRepository(cwd);
	const dir = "src/long-name-that-does-not-fit-in-the-sidebar";
	await mkdir(join(cwd, dir));
	await writeFile(join(cwd, dir, "example.ts"), "hello");
	await writeFile(join(cwd, "example.log"), "ignored");
	await start();
	await click("文件");
	await click("src/");
	await shown("修改.ts");
	terminal.type("/example");
	await shown("example.ts");
	expect(screen().join("\n")).not.toContain("example.log");
	terminal.input("\x1b");
	await click("修改.ts");
	await shown("original");
	terminal.input("\x1b");
	await click("Ctrl+G 变更");
	await shown("example.ts");
	await click("Ctrl+G 全部");
	await shown("修改.ts");
	terminal.input("@");
	await shown("@src/修改.ts");
});

it("在文件预览浮窗显示图片", async () => {
	const canvas = createCanvas(64, 32);
	canvas.getContext("2d").fillRect(0, 0, 64, 32);
	await writeFile(join(cwd, "photo.png"), canvas.toBuffer("image/png"));
	await start();
	await click("文件");
	await click("photo.png");
	await shown("▀▀▀");
});
