import { expect, it } from "vitest";
import { SessionManager } from "../../src/harness/session/history/manager.ts";
import { assistant, call, result, shell } from "../gui/helpers/transcript-fixtures.ts";
import { click, cwd, host, screen, shown, terminal, ui } from "./helpers.ts";

it("收起时只显示调用和失败状态，展开后保留标题位置并显示原命令、输出与耗时", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("检查项目");
	const command = "bun run test tests/tui/workbench.test.ts --reporter=verbose";
	manager.appendMessage({ role: "user", timestamp: 1, content: "检查测试" });
	manager.appendMessage(assistant([call, { ...shell, arguments: { command } }]));
	manager.appendMessage({ ...result, durationMs: 42, content: [{ type: "text", text: "文件内容\n".repeat(48) }] });
	manager.appendMessage({ ...result, toolCallId: shell.id, toolName: shell.name, isError: true, content: [{ type: "text", text: "测试未通过" }] });
	manager.appendMessage(assistant([{ type: "text", text: "检查结束" }], "stop"));
	await host.start(cwd);
	await click("检查项目");
	await shown("检查结束");
	await click("面板");
	terminal.width = 44;
	terminal.resize();
	await expect.poll(() => screen().find(row => row.includes("$ bun"))).toContain("…");
	const rows = screen();
	const read = rows.findIndex(row => row.includes("read app.ts:1-3"));
	expect(read).toBeGreaterThan(0);
	expect(rows.slice(read + 1, read + 4).map(row => row.trim())).toEqual(["", "", ""]);
	expect(rows[read + 4]).toMatch(/\$ bun.*….*失败/);
	expect(rows.join("")).not.toMatch(/文件内容|verbose|耗时|测试未通过/);
	await click("app.ts");
	await shown("文件内容");
	// 最后一列会临时覆盖滚动条。
	expect(screen()[read]?.slice(0, -1)).toBe(rows[read]?.slice(0, -1));
	await click("read app.ts");
	await shown("$ bun");
	expect(screen()[read]).toBe(rows[read]);
	await click("$ bun");
	await shown("verbose");
	await shown("测试未通过");
	expect(screen().filter(row => row.includes("$ bun"))).toHaveLength(1);
	expect(screen().join("")).not.toContain("文件内容");
	await click("$ bun");
	await expect.poll(() => screen().join("")).not.toMatch(/verbose|测试未通过/);
	terminal.input("\x0f");
	await shown("耗时 42 ms");
	await shown("测试未通过");
	terminal.input("\x0f");
	await expect.poll(() => screen().join("")).not.toMatch(/耗时 42 ms|测试未通过/);
});

it("读取错误和 PowerShell 长输出只在各自的卡片展开时显示", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("排查问题");
	const ps = { ...shell, name: "powershell", arguments: { command: "Get-Content log" } };
	manager.appendMessage(assistant([call, ps]));
	manager.appendMessage({ ...result, isError: true, details: { error: { message: "文件不存在" } },
		content: [{ type: "text", text: "NOT_FOUND app.ts" }] });
	manager.appendMessage({ ...result, toolCallId: ps.id, toolName: ps.name,
		content: [{ type: "text", text: "开头" + "甲".repeat(220) + "末尾" }] });
	await host.start(cwd);
	await click("排查问题");
	await click("面板");
	terminal.width = 44;
	terminal.resize();
	await shown("PS> Get-Content log");
	expect(screen().find(row => row.includes("read app.ts"))).toContain("失败");
	expect(screen().join("")).not.toMatch(/文件不存在|NOT_FOUND|开头|甲|末尾/);
	await click("read app.ts");
	await shown("NOT_FOUND app.ts");
	expect(screen().join("")).not.toContain("末尾");
	await click("PS> Get-Content log");
	await shown("开头");
	await shown("末尾");
});

it("修改卡片收起时只显示路径，展开后保留缩进与上下文并反显单行替换的改动词", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("修改代码");
	const edit = { ...call, name: "edit", arguments: { path: "app.ts" } };
	manager.appendMessage(assistant([edit]));
	const diff = [" 10 上文", "-11   const mode = 'before';", "+11   const mode = 'after';",
		" 12 中间", "-13 旧值A", "-14 旧值B", "+13 合并", " 15 下文"].join("\n");
	manager.appendMessage({ ...result, toolName: edit.name, details: { diff } });
	await host.start(cwd);
	await click("修改代码");
	await shown("edit app.ts");
	expect(screen().join("")).not.toMatch(/上文|before|after|旧值|下文/);
	await click("edit app.ts");
	await shown("-11   const mode = 'before';");
	await shown("+11   const mode = 'after';");
	await shown("上文");
	await shown("下文");
	const rendered = ui.getScreenLines().join("\n");
	expect(rendered).toContain("\x1b[7mbefore\x1b[27m");
	expect(rendered).toContain("\x1b[7mafter\x1b[27m");
	expect(rendered).not.toContain("\x1b[7m合并");
	// 重选当前会话会重放快照，保留手动展开的卡片。
	terminal.input("\x1b[17~");
	await shown("切换");
	await click("● 修改代码");
	await shown("F6 聚焦面板");
	ui.renderNow();
	expect(screen().join("")).toContain("上文");
	await click("上文");
	await expect.poll(() => screen().join("")).not.toMatch(/上文|before|after|旧值|下文/);
});

it("超出内联上限的写入结果在展开后按需打开完整差异", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("生成文件");
	const write = { ...call, name: "write", arguments: { path: "output.txt" } };
	manager.appendMessage(assistant([write]));
	const diff = "+1 超长输出开头\n+2 " + "字".repeat(65_000);
	manager.appendMessage({ ...result, toolName: write.name, details: { diff } });
	await host.start(cwd);
	await click("生成文件");
	await click("write output.txt");
	await shown("查看完整输出");
	expect(screen().join("")).not.toContain("超长输出开头");
	await click("查看完整输出");
	await shown("工具输出");
	await shown("超长输出开头");
});

it("展开用户 Shell 记录时保留多行命令和被截断的输出文件路径", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("查看命令");
	manager.appendMessage({ role: "user", timestamp: 1, content: "继续执行" });
	manager.appendMessage({
		role: "bashExecution", command: "echo '准备工作'\necho '运行命令'\necho '完整命令末尾'",
		output: "日志结束", exitCode: 0, cancelled: false, truncated: true, excludeFromContext: true,
		fullOutputPath: "/tmp/long-workspace-directory/command-results/latest.log", timestamp: 2,
	});
	manager.appendMessage(assistant([{ type: "text", text: "完成" }], "stop"));
	await host.start(cwd);
	await click("查看命令");
	await shown("日志结束");
	await click("面板");
	terminal.width = 36;
	terminal.resize();
	await expect.poll(() => screen().join("")).not.toContain("latest.log");
	await click("准备工作");
	await shown("latest.log");
	expect(screen().some(row => row.trim() === "echo '完整命令末尾'")).toBe(true);
	expect(screen().join("")).toContain("不计入上下文");
});
