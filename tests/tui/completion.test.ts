import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { agentDir, click, cwd, model, screen, shown, start, terminal } from "./helpers.ts";

it("多行草稿中逐级补全含空格的 @ 路径，保留光标后的文字", async () => {
	await mkdir(join(cwd, "project notes"));
	await writeFile(join(cwd, "project notes", "report 终稿.md"), "正文");
	await start();
	terminal.type("上文\n后文");
	terminal.input("\x01");
	terminal.type("参考 @pro");
	await shown("→ project notes/");
	terminal.input("\t");
	terminal.type("rep");
	await shown("→ report 终稿.md");
	terminal.input("\r");
	await shown('参考 @"project notes/report 终稿.md"');
	terminal.type("补充\r");
	await shown("已收到问题");
	expect(model.requests.find(request => request.tools)?.messages.at(-1)?.content).toEqual([
		{ type: "text", text: '上文\n参考 @"project notes/report 终稿.md" 补充后文' },
	]);
});

it.skipIf(process.platform === "win32")("POSIX 路径补全保留文件名中的反斜杠", async () => {
	await mkdir(join(cwd, "docs"));
	await writeFile(join(cwd, "docs", "a\\b.md"), "正文");
	await start();
	terminal.type("查看 @docs/a\\b");
	await shown("→ a\\b.md");
	terminal.input("\t");
	await shown("查看 @docs/a\\b.md");
});

it("快速输入后直接发送，不用旧文件候选覆盖后续输入", async () => {
	await writeFile(join(cwd, "report.md"), "正文");
	await start();
	terminal.type("请看 @rep");
	await shown("→ report.md");
	terminal.type("o.ts\r");
	await shown("已收到问题");
	expect(model.requests.find(request => request.tools)?.messages.at(-1)?.content).toEqual([
		{ type: "text", text: "请看 @repo.ts" },
	]);
});

it("候选还没刷新时，第一次 Tab 就按最新前缀补全", async () => {
	await writeFile(join(cwd, "main.ts"), "正文");
	await writeFile(join(cwd, "notes.md"), "正文");
	await start();
	terminal.type("查看 @");
	await shown("→ main.ts");
	terminal.type("no\t");
	await shown("查看 @notes.md");
});

it("粘贴后手动补全引号内的路径，不重复已有的引号和空格", async () => {
	await writeFile(join(cwd, "report final.md"), "正文");
	await start();
	terminal.input('\x1b[200~比较 @"rep" 版本\x1b[201~');
	for (const _ of '" 版本') terminal.input("\x1b[D");
	terminal.input("\t");
	await shown('比较 @"report final.md" 版本');
});

it("模板补全显示参数提示，只插入命令名和空格", async () => {
	await mkdir(join(agentDir, "prompts"), { recursive: true });
	await writeFile(join(agentDir, "prompts/review.md"), '---\nargument-hint: "<范围> [关注点]"\n---\n审查 $1');
	await start();
	terminal.type("/rev");
	await shown("→ /review <范围> [关注点]");
	terminal.input("\t");
	terminal.type("src");
	await shown("/review src");
	expect(screen().join("\n")).toContain("  /review <范围> [关注点]");
	terminal.input("\r");
	await shown("已收到问题");
	expect(screen().join("\n")).not.toContain("<范围>");
});

it("模糊查找命令和模型，先补全服务与 ID 再回车切换", async () => {
	await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: {
		"tui-fixture": { api: "openai-completions", baseUrl: model.url, apiKey: "fixture",
			models: [{ id: "test" }, { id: "alpha" }] },
	} }));
	await start();
	await shown("test:off");
	terminal.type("/model alp");
	await shown("→ alpha");
	terminal.input("\r");
	await shown("› alp");
	terminal.input("\x1b");
	terminal.type("/mdl");
	await shown("→ /model");
	terminal.input("\t");
	terminal.type("tui alp");
	await shown("→ alpha");
	terminal.input("\t");
	await shown("/model tui-fixture/alpha");
	terminal.input("\r");
	await shown("alpha:off");
});

it("点击欢迎页文件入口在草稿后开始补全", async () => {
	await writeFile(join(cwd, "main.ts"), "正文");
	await start();
	terminal.type("检查");
	await click("@ 引用文件");
	await shown("→ main.ts");
	terminal.input("\t");
	await shown("检查 @main.ts");
});
