import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { expect, it, vi } from "vitest";
import { SessionManager } from "../../src/harness/session/history/manager.ts";
import { assistant } from "../helpers/transcript-fixtures.ts";
import { storeSession } from "../helpers/session-fixture.ts";
import { agentDir, click, cwd, host, model, quit, reply, screen, shown, terminal, ui } from "./helpers.ts";

it("跟进和引导分开排队，取回时按投递顺序放在最新草稿前，当前回复继续", async () => {
	const pending = Promise.withResolvers<{ text: string }>();
	reply.mockReturnValueOnce(pending.promise);
	await host.start(cwd);
	await shown("就绪");
	terminal.type("开始\r");
	try {
		await expect.poll(() => model.requests.length).toBe(1);
		terminal.type("稍后检查");
		terminal.input("\x1b[13;3u");
		await shown("跟进  稍后检查");
		terminal.type("先查类型\r");
		await shown("引导  先查类型");
		await shown("排队 2");
		terminal.type("还没写完");
		terminal.input("\x1b[1;3A");
		await expect.poll(() => screen().at(-1)).not.toContain("排队");
		expect(screen().slice(-7, -2).map(row => row.split("│")[0]?.trim())).toEqual(["先查类型", "", "稍后检查", "", "还没写完"]);
		expect(screen()[0]).toContain("运行中");
	} finally { pending.resolve({ text: "第一轮完成" }); }
	await shown("第一轮完成");
	await shown("就绪");
	expect(model.requests).toHaveLength(1);
});

it("空闲时 Alt+Enter 正常提交，Ctrl+X 复制最后回复，Ctrl+R 从历史插入多行文本", async () => {
	await host.start(cwd);
	await shown("就绪");
	terminal.type("查日志\n看输出");
	terminal.input("\x1b[13;3u");
	await shown("已收到问题");
	await shown("就绪");
	terminal.type("草稿");
	const write = vi.spyOn(terminal, "write");
	terminal.input("\x18");
	await expect.poll(() => write.mock.calls.flat().join("")).toContain(`\x1b]52;c;${Buffer.from("已收到问题").toString("base64")}\x07`);
	terminal.input("\x12");
	await shown("╭─ 输入历史");
	terminal.type("日志");
	await shown("→ 查日志 看输出");
	terminal.input("\r");
	await shown("草稿查日志");
	expect(screen().at(-3)).toContain("看输出");
	expect(model.requests).toHaveLength(1);
});

it("只在空编辑器连续按 Esc 打开分支，Ctrl+C 清空草稿并防止意外退出", async () => {
	await host.start(cwd);
	await shown("就绪");
	terminal.type("!");
	await shown("! 结果计入上下文");
	terminal.type("!pwd");
	await shown("!! 结果不计入上下文");
	terminal.input("\x1b");
	ui.renderNow();
	expect(screen().join("")).not.toContain("pwd");
	terminal.type("/sta");
	await shown("/stats");
	terminal.input("\x1b");
	terminal.input("\x1b");
	ui.renderNow();
	expect(screen().join("")).toContain("/sta");
	terminal.input("\x03");
	terminal.input("\x1b");
	terminal.input("\x1b");
	await shown("暂无消息");
	terminal.input("\x1b");
	terminal.input("\x03");
	expect(quit).not.toHaveBeenCalled();
	terminal.input("\x03");
	expect(quit).toHaveBeenCalledOnce();
});

it("本地命令优先于同名模板，改名与新建会话不提交提示", async () => {
	await mkdir(join(agentDir, "prompts"), { recursive: true });
	await writeFile(join(agentDir, "prompts/new.md"), "同名模板");
	await host.start(cwd);
	await shown("就绪");
	const id = ui.sessionId;
	const dispatch = vi.spyOn(ui.client, "dispatch");
	terminal.type("/name 终端测试\r");
	await expect.poll(() => ui.snapshot?.name).toBe("终端测试");
	terminal.type("/new\r");
	await expect.poll(() => ui.snapshot && ui.sessionId !== id).toBe(true);
	expect(dispatch).toHaveBeenCalledWith({ action: "new" }, id);
	expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ action: "prompt" }), id);
	expect(model.requests).toHaveLength(0);
});

it("从侧栏恢复会话，复制最后回复并用相对路径导入会话", async () => {
	const file = await storeSession({ cwd, agentDir, provider: "tui-fixture", name: "终端历史" });
	await host.start(cwd);
	await shown("就绪");
	const path = relative(cwd, file);
	await click("终端历史");
	await shown("历史回复");
	const id = ui.sessionId;
	const write = vi.spyOn(terminal, "write");
	terminal.type("/copy\r");
	await expect.poll(() => write.mock.calls.some(([text]) => text.includes(Buffer.from("历史回复").toString("base64")))).toBe(true);
	terminal.type(`/import ${path}\r`);
	await expect.poll(() => ui.sessionId).not.toBe(id);
	await shown("历史回复");
	expect(model.requests).toHaveLength(0);
});

it("工作目录被移走后仍可用本地帮助和 /quit", async () => {
	await host.start(cwd);
	await shown("就绪");
	await rename(cwd, cwd + "-moved");
	terminal.type("/help\r");
	await shown("快捷键与命令");
	terminal.input("\x1b");
	terminal.type("/quit\r");
	await expect.poll(() => quit.mock.calls.length).toBe(1);
	expect(model.requests).toHaveLength(0);
});

it("按 Ctrl+方向键跳到相邻提问，独立于输入历史和滚动行数", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("长记录");
	for (let i = 1; i <= 3; i++) {
		manager.appendMessage({ role: "user", timestamp: i, content: "问题 " + i });
		manager.appendMessage(assistant([{ type: "text", text: "答复\n\n".repeat(22) + "结尾 " + i }], "stop"));
	}
	await host.start(cwd);
	await click("长记录");
	await shown("结尾 3");
	terminal.type("未发送");
	for (const [direction, number] of [["A", 3], ["A", 2], ["B", 3]] as const) {
		terminal.input(`\x1b[1;5${direction}`);
		await expect.poll(() => screen()[3]).toContain("问题 " + number);
		expect(screen().at(-3)).toContain("未发送");
	}
});

it("底栏按宽度展示上下文容量和统计用量，紧凑时保留模型和用量入口", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("检查消耗");
	manager.appendMessage({ role: "user", timestamp: 1, content: "继续" });
	const message = assistant([{ type: "text", text: "完成" }], "stop");
	Object.assign(message.usage, { input: 2400, output: 800, cacheRead: 12000 });
	message.usage.cost.total = 0.024;
	manager.appendMessage(message);
	await host.start(cwd);
	await click("检查消耗");
	await shown("↑2.4k ↓800");
	const footer = screen().at(-1);
	expect(footer).toContain("%/128k");
	expect(footer).toContain("R12k");
	expect(footer).toContain("~$0.024");
	await click("↑2.4k");
	await shown("缓存读取");
	await click("面板");
	terminal.width = 38;
	terminal.resize();
	await expect.poll(() => screen().at(-1)).not.toContain("↑2.4k");
	expect(screen().at(-1)).toMatch(/%.*test:off/);
});

it("输入长草稿时仍可见运行提示与上方隐藏行数，点击停止取回未发消息", async () => {
	const pending = Promise.withResolvers<{ text: string }>();
	reply.mockReturnValueOnce(pending.promise);
	await host.start(cwd);
	await shown("就绪");
	terminal.type("请稍等\r");
	try {
		await shown("Alt+Enter 跟进");
		terminal.type("补充说明");
		terminal.input("\x11");
		await shown("跟进  补充说明");
		terminal.type("下一段\n".repeat(12) + "草稿末行");
		await shown("草稿末行");
		expect(screen().find(row => row.includes("Esc 停止"))).toContain("↑ 4");
		await click("Esc 停止");
		await shown("就绪");
		terminal.input("\x12");
		await shown("╭─ 输入历史");
		terminal.input("\x1b");
		expect(screen().at(-3)).toContain("草稿末行");
		await expect.poll(() => screen().at(-1)).not.toContain("排队");
		for (let i = 0; i < 14; i++) terminal.input("\x1b[A");
		await shown("补充说明");
	} finally { pending.resolve({ text: "完成" }); }
});

it("帮助展示新按键，在窄屏筛选命令后可直接填入草稿", async () => {
	await host.start(cwd);
	await shown("就绪");
	terminal.input("\x1bOP");
	await shown("快捷键与命令");
	await shown("Alt+Enter");
	await shown("Ctrl+R");
	await shown("Esc Esc");
	terminal.width = 48;
	terminal.height = 15;
	terminal.resize();
	await expect.poll(() => screen().length).toBe(15);
	terminal.type("导出");
	await shown("→ /export");
	terminal.input("\r");
	await shown("/export jsonl");
	expect(ui.hasOverlay()).toBe(false);
});

it("终端导出支持额外空格，选择不支持的 HTML 时提示改用 JSONL", async () => {
	await host.start(cwd);
	await shown("就绪");
	const directory = vi.spyOn(process, "cwd").mockReturnValue(cwd);
	try {
		terminal.type("/export  jsonl\r");
		await shown("已导出");
		const content = await readFile(join(cwd, `${ui.sessionId}.jsonl`), "utf8");
		expect(content).toContain(`"id":"${ui.sessionId}"`);
		terminal.type("/export html\r");
		await shown("仅支持 /export jsonl");
	} finally { directory.mockRestore(); }
});

it("侧栏搜索中 Ctrl+C 返回编辑器，保留主输入框的草稿", async () => {
	await host.start(cwd);
	await shown("就绪");
	terminal.type("尚未提交");
	await click("会话");
	terminal.type("/关键词");
	await shown("/ 关键词");
	terminal.input("\x03");
	terminal.type("的内容");
	await shown("尚未提交的内容");
	expect(quit).not.toHaveBeenCalled();
});
