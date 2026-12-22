import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";
import { expect, it, onTestFinished } from "vitest";
import { InlineImages } from "../../src/tui/transcript/images.ts";
import { MessageLayout } from "../../src/tui/transcript/layout.ts";
import { cwd, reply, screen, shown, start, terminal, ui } from "./helpers.ts";

function hyperlinks(enabled: boolean) {
	const original = getCapabilities();
	onTestFinished(() => setCapabilities(original));
	setCapabilities({ ...original, hyperlinks: enabled });
}

function targets(lines: string[]) {
	return Array.from(lines.join("\n").matchAll(/\x1b\]8;;([^\x1b\x07]+)\x1b\\/g), match => match[1]);
}

it("按会话目录生成 Markdown 文件链接，去掉行列号和行范围，保留原有 URL", async () => {
	hyperlinks(true);
	const file = join(cwd, "笔记 1.md");
	await writeFile(file, "");
	reply.mockReturnValueOnce({ text: [
		`[相对](<笔记 1.md:12:3>) [绝对](<${file}#L3-L5>) [缺失](missing.md:5)`,
		"[网站](https://pi.dev/)",
	].join("\n\n") });
	await start();
	terminal.type("查看链接\r");
	await shown("网站");
	const url = pathToFileURL(file).href;
	expect(targets(ui.getScreenLines())).toEqual([url, url, "https://pi.dev/"]);
	expect(screen().join("\n")).toContain("相对 绝对 缺失 (missing.md:5)");
});

it("终端不支持超链接时显示原始路径和行号", async () => {
	hyperlinks(false);
	await writeFile(join(cwd, "notes.md"), "");
	reply.mockReturnValueOnce({ text: "[笔记](notes.md:12) [网站](https://pi.dev/)" });
	await start();
	terminal.type("查看笔记\r");
	await shown("笔记 (notes.md:12) 网站 (https://pi.dev/)");
	expect(targets(ui.getScreenLines())).toEqual([]);
});

it("SSH 会话中的文件链接不指向本机同名文件", async () => {
	hyperlinks(true);
	const file = join(cwd, "notes.md");
	await writeFile(file, "");
	const layout = new MessageLayout(ui.theme, 120, new InlineImages(ui, () => {}), new Map(), "ssh://dev/repo");
	layout.text("reply", `[绝对](<${file}>) [相对](notes.md) [网站](https://pi.dev/)`);
	expect(targets(layout.lines)).toEqual(["https://pi.dev/"]);
});
