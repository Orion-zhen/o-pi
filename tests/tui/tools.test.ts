import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SessionManager } from "../../src/harness/session/history/manager.ts";
import { assistant, call, result, shell, text, user } from "../helpers/transcript-fixtures.ts";
import { click, cwd, hidden, reply, screen, shown, start, terminal } from "./helpers.ts";

it("单击独立展开工具并保留标题位置，Ctrl+O 一起展开或收起", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("检查项目");
	const command = "bun run test tests/tui/workbench.test.ts tests/tui/interaction.test.ts --reporter=verbose";
	const read = { ...call, arguments: { path: "app.ts", lines: "1-48" } };
	manager.appendMessage(user);
	manager.appendMessage(assistant([read, { ...shell, arguments: { command } }]));
	manager.appendMessage({ ...result, durationMs: 42, content: [text("// 文件内容\n".repeat(48))] });
	manager.appendMessage({ ...result, toolCallId: shell.id, toolName: shell.name, isError: true, content: [text("测试未通过")] });
	manager.appendMessage(assistant([text("检查结束")], "stop"));
	await start();
	await click("检查项目");
	await shown("检查结束");
	const title = "read app.ts:1-48";
	const row = screen().findIndex(line => line.includes(title));
	expect(screen().find(line => line.includes("$ bun"))).toMatch(/….*失败/);
	expect(screen().join("")).not.toMatch(/文件内容|verbose|耗时|测试未通过/);
	await click(title);
	await shown("文件内容");
	expect(screen()[row]).toContain(title);
	await click(title);
	await click("$ bun");
	await shown("verbose");
	await shown("测试未通过");
	expect(screen().join("")).not.toContain("文件内容");
	terminal.input("\x0f");
	await shown("耗时 42 ms");
	await shown("测试未通过");
	terminal.input("\x0f");
	await expect.poll(() => screen().join("")).not.toMatch(/耗时 42 ms|测试未通过/);
});

it("显示 Pi 历史搜索的模式和路径，展开 PowerShell 卡片可读到长行末尾", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("排查日志");
	const find = { ...call, id: "find-1", name: "find", arguments: { pattern: "*.log", path: "logs" } };
	const grep = { ...call, id: "grep-1", name: "grep", arguments: { pattern: "timeout", path: "logs" } };
	const ps = { ...shell, name: "powershell", arguments: { command: "Get-Content app.log" } };
	manager.appendMessage(user);
	manager.appendMessage(assistant([find, grep, ps]));
	manager.appendMessage({ ...result, toolCallId: find.id, toolName: find.name, content: [text("app.log")] });
	manager.appendMessage({ ...result, toolCallId: grep.id, toolName: grep.name, content: [text("app.log:1: timeout")] });
	manager.appendMessage({ ...result, toolCallId: ps.id, toolName: ps.name, content: [text("请求记录 ".repeat(30) + "连接超时")] });
	await start();
	await click("排查日志");
	await shown("find *.log in logs");
	await shown("grep /timeout/ in logs");
	await click("PS> Get-Content app.log");
	await shown("连接超时");
});

it("展开修改卡片可见带上下文的差异，重选当前会话后保持展开", async () => {
	await writeFile(join(cwd, "app.ts"), "function run() {\n  const mode = 'before';\n}");
	reply.mockReturnValueOnce({ tool: "read", args: { path: "app.ts" } })
		.mockReturnValueOnce({ tool: "edit", args: { path: "app.ts", edits: [{ old: "before", new: "after" }] } })
		.mockReturnValueOnce({ text: "修改完成" });
	await start();
	terminal.type("/name 修改代码\r");
	await expect.poll(() => screen()[0]).toContain("修改代码");
	terminal.type("将 app.ts 的模式改为 after\r");
	await shown("修改完成");
	expect(screen().join("")).not.toContain("const mode");
	await click("edit app.ts");
	await shown("-2   const mode = 'before';");
	await shown("+2   const mode = 'after';");
	terminal.input("\x1b[17~");
	await shown("切换");
	await click("● 修改代码");
	await shown("F6 聚焦面板");
	await click("function run()");
	await hidden("const mode");
});

it("超出内联上限的写入结果在展开后按需打开完整差异", async () => {
	await writeFile(join(cwd, "output.txt"), "历史日志首行\n" + "info: request processed successfully\n".repeat(2000));
	reply.mockReturnValueOnce({ tool: "write", args: { path: "output.txt", content: "本次运行成功\n" } })
		.mockReturnValueOnce({ text: "已覆盖日志" });
	await start();
	terminal.type("用本次结果覆盖 output.txt\r");
	await shown("已覆盖日志");
	await click("write output.txt");
	await shown("查看完整输出");
	expect(screen().join("")).not.toContain("历史日志首行");
	await click("查看完整输出");
	await shown("工具输出");
	await shown("历史日志首行");
});

it("展开用户 Shell 记录时保留多行命令和被截断的输出文件路径", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("查看命令");
	manager.appendMessage(user);
	manager.appendMessage(assistant([text("请在 web 目录运行测试")], "stop"));
	const fullOutputPath = "/tmp/opi-output-2a4bf9846b1141118bc10aab0b8b803b";
	manager.appendMessage({
		role: "bashExecution", command: "cd packages/web\nbun run test --reporter=verbose",
		output: "测试完成", exitCode: 0, cancelled: false, truncated: true, excludeFromContext: true,
		fullOutputPath, timestamp: 101,
	});
	await start();
	await click("查看命令");
	await shown("测试完成");
	await click("面板");
	terminal.resize(36);
	await hidden(fullOutputPath.slice(-8));
	await click("cd packages/web");
	await shown(fullOutputPath.slice(-8));
	expect(screen().some(row => row.trim() === "bun run test --reporter=verbose")).toBe(true);
	expect(screen().join("")).toContain("不计入上下文");
});
