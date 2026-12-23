import { expect, it, vi } from "vitest";
import { SessionManager } from "../../src/harness/session/history/manager.ts";
import { assistant } from "../helpers/transcript-fixtures.ts";
import { click, cwd, host, model, screen, shown, start, terminal, ui } from "./helpers.ts";

async function openBranches() {
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("多路对话");
	const ask = (content: string) => manager.appendMessage({ role: "user", timestamp: 1, content });
	const reply = (text: string) => manager.appendMessage(assistant([{ type: "text", text }], "stop"));
	ask("起点");
	const root = reply("共同回复");
	ask("旧问题");
	reply("旧回复");
	manager.branch(root.id);
	ask("新问题");
	const current = reply("新回复");
	manager.appendLabelChange(current.id, "进度");
	await start();
	await click("多路对话");
	await shown("新回复");
	await click("分支");
}

it("分叉平级排列，优先当前路径，隐藏叶节点和提问筛选都定位到最近可见祖先", async () => {
	await openBranches();
	await shown("→ │  ● [进度] 新回复");
	expect(screen().join("\n")).toMatch(/├─ • 你 新问题[\s\S]+└─ · 你 旧问题/);
	terminal.input("\x15");
	await shown("→ ├─ ● 你 新问题");
	expect(screen().join("\n")).not.toContain("[进度]");
	terminal.input("\x1b[B");
	await click("Ctrl+U 显示全部");
	await shown("→ └─ · 你 旧问题");
	terminal.type("/旧 回复");
	await shown("→ · 旧回复");
	expect(screen().join("\n")).not.toContain("Ctrl+U");
	terminal.input("\r");
	await shown("切换到此处");
});

it("在分支面板添加标签后按标签搜索，清空标签时保留原消息", async () => {
	await openBranches();
	terminal.resize(76);
	await expect.poll(() => ui.hasOverlay()).toBe(true);
	await click("Ctrl+U 只看提问");
	await shown("Ctrl+U 显示全部");
	await click("你 旧问题");
	await click("编辑标签");
	await shown("分支标签");
	terminal.type("待办\r");
	await shown("你 [待办] 旧问题");
	terminal.type("/待办");
	await shown("→ · 你 [待办] 旧问题");
	terminal.input("\r");
	await click("编辑标签");
	await shown("分支标签");
	terminal.input("\x15");
	terminal.input("\r");
	await shown("无匹配项");
	terminal.input("\x1b");
	await shown("→ └─ · 你 旧问题");
	expect(screen().join("\n")).not.toContain("待办");
});

it("浮窗转为停靠栏后继续搜索，重新打开分支时定位到当前消息", async () => {
	await openBranches();
	terminal.input("\x02");
	terminal.resize(76);
	terminal.type("/tree\r/旧");
	await shown("/ 旧");
	terminal.resize(128);
	await expect.poll(() => ui.hasOverlay()).toBe(false);
	terminal.type("回复");
	await shown("→ · 旧回复");
	terminal.input("\x1b");
	await shown("Ctrl+U 只看提问");
	terminal.input("\x02");
	terminal.type("/tree\r");
	await shown("→ │  ● [进度] 新回复");
});

it("切回用户提问时用原文替换草稿，避免下次提交拼入未发内容", async () => {
	await openBranches();
	terminal.input("\x1b");
	terminal.type("未发草稿");
	await shown("未发草稿");
	await click("你 旧问题");
	await click("切换到此处");
	await expect.poll(() => screen().at(-3)).toContain("旧问题");
	expect(screen().join("\n")).not.toContain("未发草稿");
});

it("总结后切换仅提交离开的分支与自定义要求", async () => {
	await openBranches();
	await click("旧回复");
	await click("总结后切换");
	await shown("总结要求");
	terminal.type("保留关键结论\r");
	await shown("分支摘要");
	const request = JSON.stringify(model.requests.at(-1)?.messages);
	expect(request).toContain("保留关键结论");
	expect(request).toContain("新问题");
	expect(request).not.toContain("旧问题");
	expect(request).not.toContain("起点");
});

it("会话搜索优先匹配标题，再在同一条正文里查找多个关键词，Enter 恢复选中的会话", async () => {
	const store = (name: string, user: string, answer: string) => {
		const manager = SessionManager.create(cwd);
		manager.appendSessionInfo(name);
		manager.appendMessage({ role: "user", timestamp: 1, content: user });
		manager.appendMessage(assistant([{ type: "text", text: answer }], "stop"));
	};
	store("定位记录", "背景说明".repeat(40) + "查找 Foo 日志", "故障解决");
	store("核对记录", "列举原因", "Foo 对应的日志位置");
	store("无关记录", "查找日志", "Foo 的位置");
	store("Foo 日志维护", "整理", "已完成");
	await start();
	await shown("定位记录");
	await click("会话");
	terminal.type("/foo 日志");
	await shown("→ · Foo 日志维护");
	await shown("· 定位记录  你");
	await shown("· 核对记录  助手");
	const rows = screen();
	expect(rows.find(row => row.includes("定位记录"))).toContain("查找 Foo 日志");
	expect(rows.find(row => row.includes("核对记录"))).toContain("Foo 对应的日志");
	expect(rows.join("\n")).not.toContain("无关记录");
	terminal.input("\x15");
	terminal.type("故障解决");
	await shown("→ · 定位记录  助手");
	terminal.input("\r");
	await shown("背景说明");
	await expect.poll(() => screen()[0]).toContain("定位记录");
});

it("退出会话搜索会停止扫描，读取失败时仍能按标题恢复", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("存档");
	manager.appendMessage({ role: "user", timestamp: 1, content: "继续上次任务" });
	manager.appendMessage(assistant([{ type: "text", text: "已就绪" }], "stop"));
	await start();
	await shown("存档");
	await click("会话");
	using scan = vi.spyOn(host.sessionSearch, "search");
	// 模拟慢磁盘读取和下一次读取失败，按键、局部筛选和会话切换仍走真实界面。
	scan.mockImplementationOnce(async function* (_, _match, signal) {
		await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
		throw signal.reason;
	});
	terminal.type("/关键词");
	await expect.poll(() => scan.mock.calls.length).toBe(1);
	terminal.input("\x1b");
	expect(scan.mock.calls[0]?.[2].aborted).toBe(true);
	await shown("新建会话");
	scan.mockImplementationOnce(async function* () { throw new Error("目录读取失败"); });
	terminal.type("/存档");
	await shown("搜索失败 目录读取失败");
	terminal.input("\r");
	await shown("继续上次任务");
	expect(screen().join("\n")).not.toContain("搜索失败");
});
