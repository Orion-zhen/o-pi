import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { expect, it, vi } from "vitest";
import { SessionManager } from "../../src/harness/session/history/manager.ts";
import { assistant, billedReply } from "../helpers/transcript-fixtures.ts";
import { storeSession } from "../helpers/session-fixture.ts";
import { agentDir, click, cwd, model, quit, reply, screen, shown, start, terminal, ui } from "./helpers.ts";

it("跟进和引导分开排队，取回时按投递顺序放在最新草稿前，当前回复继续", async () => {
	const pending = Promise.withResolvers<{ text: string }>();
	reply.mockReturnValueOnce(pending.promise);
	await start();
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
		expect(screen().join("")).toMatch(/先查类型.*稍后检查.*还没写完/);
		expect(screen()[0]).toContain("运行中");
	} finally { pending.resolve({ text: "第一轮完成" }); }
	await shown("第一轮完成");
	await shown("就绪");
	expect(model.requests).toHaveLength(1);
});

it("空闲时 Alt+Enter 正常提交，Ctrl+X 复制最后回复，Ctrl+R 连续筛选并插入多行历史", async () => {
	await start();
	terminal.type("查日志\n看输出");
	terminal.input("\x1b[13;3u");
	await shown("已收到问题");
	await shown("就绪");
	terminal.input("\x18");
	await expect.poll(() => terminal.writes).toContain(`\x1b]52;c;${Buffer.from("已收到问题").toString("base64")}\x07`);
	reply.mockReturnValueOnce({ text: "检查完成" });
	terminal.type("检查文档\r");
	await shown("检查完成");
	terminal.type("草稿\x12日志\r");
	await shown("草稿查日志");
	expect(screen().at(-3)).toContain("看输出");
	expect(model.requests).toHaveLength(2);
});

it("粘贴长 Shell 命令后可用 Esc 清空，再次粘贴提交时执行完整命令", async () => {
	terminal.resize(80);
	await start();
	const command = "echo " + "x".repeat(1024);
	const paste = `\x1b[200~  !!${command}\n\x1b[201~`;
	terminal.input(paste);
	await shown("!! 结果不计入上下文");
	terminal.input("\x1b");
	await expect.poll(() => screen().join("")).not.toContain("结果不计入上下文");
	terminal.input(paste);
	terminal.input("\r");
	await expect.poll(() => ui.snapshot?.entries.at(-1)?.messages.at(-1)).toMatchObject({
		role: "bashExecution", command, excludeFromContext: true, exitCode: 0,
	});
	expect(model.requests).toHaveLength(0);
});

it("只在空编辑器连续按 Esc 打开分支，Ctrl+C 清空草稿并防止意外退出", async () => {
	await start();
	terminal.type("!");
	await shown("! 结果计入上下文");
	terminal.type("!pwd");
	await shown("!! 结果不计入上下文");
	terminal.input("\x1b");
	await expect.poll(() => screen().join("")).not.toContain("结果不计入上下文");
	terminal.type("/sta");
	await shown("/stats");
	terminal.input("\x1b");
	terminal.input("\x1b");
	await expect.poll(() => screen().join("")).not.toContain("/stats");
	expect(screen().at(-3)).toContain("/sta");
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

it("本地命令优先于同名模板，改名、新建和退出不提交提示", async () => {
	await mkdir(join(agentDir, "prompts"), { recursive: true });
	await writeFile(join(agentDir, "prompts/new.md"), "同名模板");
	await start();
	const id = ui.sessionId;
	terminal.type("/name 终端测试\r");
	await expect.poll(() => screen()[0]).toContain("终端测试");
	terminal.type("/new\r");
	await expect.poll(() => ui.snapshot && ui.sessionId !== id).toBe(true);
	terminal.type("/quit\r");
	expect(quit).toHaveBeenCalledOnce();
	expect(model.requests).toHaveLength(0);
});

it.each(["命令参数", "弹窗"])("通过%s从工作目录的相对路径导入历史会话", async entry => {
	const file = await storeSession({ cwd, agentDir, provider: "tui-fixture", name: "终端历史" });
	await start();
	const path = relative(cwd, file);
	if (entry === "弹窗") {
		terminal.type("/import\r");
		await shown("JSONL 路径");
		terminal.type(path + "\r");
	} else terminal.type(`/import ${path}\r`);
	await shown("历史回复");
	expect(model.requests).toHaveLength(0);
});

it("按 Ctrl+方向键跳到相邻提问，独立于输入历史和滚动行数", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("长记录");
	for (let i = 1; i <= 3; i++) {
		manager.appendMessage({ role: "user", timestamp: i, content: "问题 " + i });
		manager.appendMessage(assistant([{ type: "text", text: "答复\n\n".repeat(22) + "结尾 " + i }], "stop"));
	}
	await start();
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
	manager.appendMessage(billedReply);
	await start();
	await click("检查消耗");
	await shown("↑120 ↓40");
	const footer = screen().at(-1);
	expect(footer).toContain("%/128k");
	expect(footer).toContain("R80");
	expect(footer).toContain("$0.033");
	await click("↑120");
	await shown("缓存读取");
	await click("面板");
	terminal.resize(38);
	await expect.poll(() => screen().at(-1)).not.toContain("↑120");
	expect(screen().at(-1)).toMatch(/%.*test:off/);
});

it.each([false, true])("底栏和统计页区分未定价与零费用，服务商返回费用：%s", async totalFromProvider => {
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("费用检查");
	const message = assistant([{ type: "text", text: "完成" }], "stop");
	message.usage.cost.totalFromProvider = totalFromProvider;
	manager.appendMessage(message);
	await start();
	await click("费用检查");
	await shown("↑1 ↓1");
	expect(screen().at(-1)?.includes("$0.000")).toBe(totalFromProvider);
	await click("统计");
	await shown("对话轮次");
	expect(screen().join("\n").includes("$0.0000")).toBe(totalFromProvider);
});

it("忙碌时 Ctrl+C 直接强制停止，不等待暂停", async () => {
	const pending = Promise.withResolvers<{ text: string }>();
	reply.mockReturnValueOnce(pending.promise);
	await start();
	terminal.type("原任务\r");
	try {
		await shown("Esc 暂停");
		terminal.input("\x03");
		await shown("就绪");
		expect(ui.snapshot?.canResume).toBe(false);
		expect(quit).not.toHaveBeenCalled();
	} finally { pending.resolve({ text: "完成" }); }
});

it("长按 Esc 不会从暂停升级为停止，空行回车继续原请求", async () => {
	await writeFile(join(cwd, "test.txt"), "resume-content");
	const pending = Promise.withResolvers<{ tool: string; args: { path: string } }>();
	reply.mockReturnValueOnce(pending.promise);
	await start();
	terminal.type("原任务\r");
	try {
		await expect.poll(() => model.requests.length).toBe(1);
		terminal.input("\x1b");
		await shown("暂停中");
		terminal.input("\x1b[27;1:2u");
		expect(screen().join("\n")).not.toContain("Alt+Enter 跟进");
		pending.resolve({ tool: "read", args: { path: "test.txt" } });
		await shown("已暂停 · 空行回车继续");
		terminal.type("\r");
		await shown("已收到问题");
		expect(model.requests.at(-1)?.messages.filter(m => m.role === "user")).toHaveLength(1);
		expect(model.requests.at(-1)?.messages.at(-1)?.content).toContain("resume-content");
	} finally { pending.resolve({ tool: "read", args: { path: "test.txt" } }); }
});

it("输入长草稿时仍可见运行提示与上方隐藏行数，点击暂停取回未发消息后可强制停止", async () => {
	const pending = Promise.withResolvers<{ text: string }>();
	reply.mockReturnValueOnce(pending.promise);
	await start();
	terminal.type("请稍等\r");
	try {
		await shown("Alt+Enter 跟进");
		terminal.type("补充说明");
		terminal.input("\x11");
		await shown("跟进  补充说明");
		terminal.type("下一段\n".repeat(12) + "草稿末行");
		await shown("草稿末行");
		expect(screen().find(row => row.includes("Esc 暂停"))).toContain("↑ 4");
		await click("Esc 暂停");
		await shown("Esc 停止");
		await expect.poll(() => screen().at(-1)).not.toContain("排队");
		await click("Esc 停止");
		await shown("就绪");
		expect(screen().at(-3)).toContain("草稿末行");
		for (let i = 0; i < 14; i++) terminal.input("\x1b[A");
		await shown("补充说明");
	} finally { pending.resolve({ text: "完成" }); }
});

it("从窄屏帮助筛选并执行导出命令，将对话保存到启动目录", async () => {
	const launchDir = dirname(cwd);
	using _directory = vi.spyOn(process, "cwd").mockReturnValue(launchDir);
	await start();
	terminal.type("检查日志\r");
	await shown("已收到问题");
	terminal.input("\x1bOP");
	await shown("快捷键与命令");
	terminal.resize(48, 15);
	await expect.poll(() => screen().length).toBe(15);
	terminal.type("导出");
	await shown("→ /export");
	terminal.input("\r");
	await shown("/export jsonl");
	terminal.input("\r");
	await shown("已导出");
	const content = await readFile(join(launchDir, `${ui.sessionId}.jsonl`), "utf8");
	expect(content).toContain("检查日志");
	expect(content).toContain("已收到问题");
	terminal.type("/export html\r");
	await shown("仅支持 /export jsonl");
});

it("侧栏搜索中 Ctrl+C 返回编辑器，保留主输入框的草稿", async () => {
	await start();
	terminal.type("尚未提交");
	await click("会话");
	terminal.type("/关键词");
	await shown("/ 关键词");
	terminal.input("\x03");
	terminal.type("的内容");
	await shown("尚未提交的内容");
	expect(quit).not.toHaveBeenCalled();
});
