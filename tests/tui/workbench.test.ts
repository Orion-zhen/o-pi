import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getCapabilities, setCapabilities, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { createCanvas } from "@napi-rs/canvas";
import { expect, it, vi } from "vitest";
import { SessionManager } from "../../src/harness/session/history/manager.ts";
import type { ReviewOpinion } from "../../src/harness/tools/approval/review/dialog-types.ts";
import type { FileApprovalRequest } from "../../src/harness/tools/approval/types.ts";
import { contextIcon, toolIcons } from "../../src/tui/ui/theme.ts";
import { configureModel } from "../helpers/model-fixture.ts";
import { storeSession } from "../helpers/session-fixture.ts";
import { assistant, call, result } from "../helpers/transcript-fixtures.ts";
import { writeConfigs } from "../helpers/configs.ts";
import { agentDir, click, cwd, host, model, reply, screen, shown, terminal, ui } from "./helpers.ts";

it("答复项目信任后，顶栏显示会话名、工作目录和 Git 分支，回车提交消息", async () => {
	execFileSync("git", ["init", "-q", "-b", "tui-branch"], { cwd, windowsHide: true });
	await writeConfigs(agentDir, { resources: { default_project_trust: "ask" } });
	await mkdir(join(cwd, ".pi"));
	await writeFile(join(cwd, ".pi", "APPEND_SYSTEM.md"), "TUI_PROJECT_INSTRUCTION");
	await Promise.all([host.start(cwd), click("仅本次信任")]);
	await shown("就绪");
	terminal.type("/name\r");
	await shown("会话名称");
	expect(ui.hasOverlay()).toBe(true);
	terminal.type("终端会话\r");
	await shown("tui-branch");
	await expect.poll(() => ui.snapshot?.name).toBe("终端会话");
	const [header] = screen();
	for (const text of ["project", "tui-branch", "就绪"]) expect(header).toContain(text);
	expect(header).toMatch(/面板.*会话.*分支.*统计/);
	expect(screen()[1]).toMatch(/^─+│/);
	expect(screen().at(-2)).toMatch(/^─+│/);
	expect(screen().at(-1)).toContain(contextIcon + " 0.0%");
	expect(screen().at(-1)).toMatch(/ +tui-fixture\/test:off │/);
	expect(screen().at(-1)).not.toContain("帮助");
	expect(ui.hasOverlay()).toBe(false);
	terminal.type("测试问题");
	await shown("测试问题");
	expect(screen().join("\n")).not.toContain("发送");
	terminal.input("\r");
	await shown("已收到问题");
	await shown("就绪");
	expect(screen().join("\n")).not.toContain("思考末行");
	await click("展开");
	await shown("思考末行");
	terminal.input("\x14");
	await expect.poll(() => screen().join("\n")).not.toContain("思考末行");
	await click("› 展开思考");
	await shown("思考末行");
	await click("收起思考");
	await expect.poll(() => screen().join("\n")).not.toContain("思考末行");
	terminal.input("\x14");
	await shown("思考末行");
	const request = model.requests.find(req => req.tools);
	expect(JSON.stringify(request?.messages)).toContain("TUI_PROJECT_INSTRUCTION");
	expect(request?.messages.at(-1)?.content).toEqual([{ type: "text", text: "测试问题" }]);
});

it("回复过程中追加正文，结束后只显示一次完整回复", async () => {
	const chunks = ["分段", "回复", "第一行", "和", "第二行", "全部完成"];
	reply.mockReturnValueOnce({ text: chunks.join(""), chunks, intervalMs: 100 });
	await host.start(cwd);
	await shown("就绪");
	terminal.type("开始输出\r");
	await shown("分段回复");
	expect(screen()[0]).toContain("运行中");
	await shown("就绪");
	expect(screen().filter(row => row.includes(chunks.join("")))).toHaveLength(1);
});

it("从右栏恢复历史，缩窄后在浮窗切换统计和分支，再回到停靠栏新建会话", async () => {
	await storeSession({ cwd, agentDir, provider: "tui-fixture", name: "上次对话" });
	await host.start(cwd);
	await click("上次对话");
	await shown("历史回复");
	await click("统计");
	await shown("对话轮次");
	expect(ui.hasOverlay()).toBe(false);
	terminal.width = 80;
	terminal.resize();
	await expect.poll(() => ui.hasOverlay()).toBe(true);
	await shown("对话轮次");
	await click("分支");
	await shown("你 历史问题");
	terminal.width = 128;
	terminal.resize();
	await expect.poll(() => ui.hasOverlay()).toBe(false);
	await shown("你 历史问题");
	await click("会话");
	terminal.input("\x1b");
	terminal.type("尚未发出的草稿");
	await click("新建会话");
	await shown("未命名会话");
	terminal.input("\x1f");
	ui.renderNow();
	expect(screen().join("\n")).not.toContain("尚未发出的草稿");
	expect(screen().join("\n")).not.toContain("历史回复");
	await click("上次对话");
	await shown("尚未发出的草稿");
});

it("遥测只在独立浮窗中打开，关闭后保留统计页签", async () => {
	await host.start(cwd);
	await shown("未命名会话");
	expect(screen()[0]).not.toContain("遥测");
	await click("统计");
	await shown("对话轮次");
	terminal.input("\x1b");
	terminal.type("/telemetry\r");
	await shown("本次运行");
	expect(ui.hasOverlay()).toBe(true);
	terminal.input("\x1b");
	await expect.poll(() => ui.hasOverlay()).toBe(false);
	await shown("对话轮次");
});

it("在会话和分支中搜索，Esc 退出搜索后普通输入回到草稿", async () => {
	await storeSession({ cwd, agentDir, provider: "tui-fixture", name: "历史会话" });
	await storeSession({ cwd, agentDir, provider: "tui-fixture", name: "提交检查" });
	await host.start(cwd);
	await shown("提交检查");
	await click("会话");
	terminal.type("/历史");
	await shown("/ 历史");
	expect(screen().join("\n")).not.toContain("提交检查");
	terminal.input("\r");
	await shown("历史回复");
	await click("分支");
	terminal.type("/问题");
	await shown("/ 问题");
	expect(screen().some(row => row.includes("你 历史问题"))).toBe(true);
	terminal.input("\x1b");
	await expect.poll(() => screen().join("\n")).not.toContain("退出搜索");
	terminal.type("新草稿");
	await shown("新草稿");
});

it("用补全命令打开窄屏统计，直接输入后点击模型和思考档位并保留草稿", async () => {
	await host.start(cwd);
	await shown("就绪");
	await click("面板");
	await expect.poll(() => screen().join("\n")).not.toContain("新建会话");
	terminal.width = 72;
	terminal.resize();
	terminal.type("/sta");
	await shown("/stats");
	terminal.input("\t");
	terminal.input("\r");
	await shown("对话轮次");
	expect(ui.hasOverlay()).toBe(true);
	terminal.type("下一条消息");
	await shown("下一条消息");
	expect(ui.hasOverlay()).toBe(false);
	await click("tui-fixture/test:off");
	await shown("选择模型");
	terminal.type("tui-fixture");
	await shown("✓ test");
	await click("Esc 关闭");
	await expect.poll(() => screen().join("\n")).not.toContain("选择模型");
	await expect.poll(() => ui.hasOverlay()).toBe(false);
	await click("off");
	await shown("思考级别");
	expect(ui.hasOverlay()).toBe(true);
	terminal.input("\x1b");
	await expect.poll(() => ui.hasOverlay()).toBe(false);
	expect(screen().join("\n")).toContain("下一条消息");
});

it("模型和思考选择器定位当前值，快捷键切换档位不影响草稿", async () => {
	await configureModel(agentDir, model.url, "tui-fixture", { reasoning: true, settings: { default_thinking_level: "medium" } });
	await host.start(cwd);
	await shown("test:medium");
	terminal.type("保留输入");
	terminal.input("\x0c");
	await shown("→ ✓ test");
	await shown("[tui-fixture]");
	terminal.input("\x1b");
	await click("medium");
	await shown("→ ✓ medium");
	terminal.type("low");
	terminal.input("\r");
	await shown("test:low");
	expect(ui.hasOverlay()).toBe(false);
	terminal.input("\x1b[Z");
	await shown("test:medium");
	expect(screen().join("\n")).toContain("保留输入");
});

it("无参思考命令打开档位选择，带参数时直接切换档位", async () => {
	await configureModel(agentDir, model.url, "tui-fixture", { reasoning: true, settings: { default_thinking_level: "medium" } });
	await host.start(cwd);
	await shown("test:medium");
	terminal.type("/thinking\r");
	await shown("筛选思考级别");
	terminal.input("\x1b");
	terminal.type("/thinking high\r");
	await shown("test:high");
	expect(ui.hasOverlay()).toBe(false);
	expect(model.requests).toHaveLength(0);
});

it("模型选择保留范围筛选，按服务区分同名模型，只有显式保存才改变默认值", async () => {
	const service = (name: string) => ({
		api: "openai-completions", baseUrl: model.url, apiKey: "fixture",
		models: [{ id: "test", name, reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 4096 }],
	});
	await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: {
		"tui-fixture": service("常用模型"), second: service("另一模型"),
	} }));
	await writeConfigs(agentDir, { model: {
		default_provider: "tui-fixture", default_model: "test", enabled_models: ["tui-fixture/test"], default_thinking_level: "medium",
	} });
	await host.start(cwd);
	await shown("test:medium");
	terminal.input("\x0c");
	await shown("常用");
	terminal.type("second");
	await shown("无匹配项");
	terminal.input("\t");
	await shown("[second]");
	await shown("另一模型");
	terminal.input("\r");
	await shown("second/test:medium");
	const defaults = () => host.initial?.interactive?.runtime.session.settingsManager.model.global;
	expect(defaults()?.default_provider).toBe("tui-fixture");
	terminal.input("\x0c");
	await shown("选择模型");
	terminal.input("\t");
	await expect.poll(() => screen().find(row => row.includes("→ ✓ test"))).toContain("[second]");
	terminal.input("\x13");
	await expect.poll(() => defaults()?.default_provider).toBe("second");
	await click("medium");
	await shown("思考级别");
	terminal.type("high");
	terminal.input("\x13");
	await expect.poll(() => defaults()?.default_thinking_level).toBe("high");
	await shown("second/test:high");
});

it("管理常用模型时可连续勾选、排序和保存，选用与循环切换保留草稿和启动默认值", async () => {
	await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: {
		"tui-fixture": { api: "openai-completions", baseUrl: model.url, apiKey: "fixture",
			models: [{ id: "test" }, { id: "alpha" }, { id: "beta" }] },
	} }));
	await host.start(cwd);
	await shown("test:off");
	terminal.type("/scoped-models\r");
	await shown("常用模型");
	terminal.type("tui-fixture");
	await click("○ alpha");
	await shown("→ ✓ alpha");
	await click("○ beta");
	await shown("→ ✓ beta");
	const defaults = () => host.initial?.interactive?.runtime.session.settingsManager.model.global;
	expect(defaults()?.enabled_models).toEqual([]);
	terminal.input("\x1b[1;3A");
	await expect.poll(() => screen().join("\n")).toMatch(/→ ✓ beta[\s\S]*✓ alpha/);
	await click("Ctrl+S 保存常用");
	await expect.poll(() => defaults()?.enabled_models).toEqual(["tui-fixture/beta", "tui-fixture/alpha"]);
	await expect.poll(() => screen().join("\n")).not.toContain("未保存");
	await click("Ctrl+Enter 选用");
	await shown("beta:off");
	expect(ui.hasOverlay()).toBe(false);
	terminal.type("保留草稿");
	terminal.input("\x10");
	await shown("alpha:off");
	terminal.input("\x1bp");
	await shown("beta:off");
	expect(screen().join("\n")).toContain("保留草稿");
	expect(defaults()?.default_model).toBe("test");
	terminal.input("\x03");
	terminal.type("/model tui-fixture/test\r");
	await shown("test:off");
	terminal.type("/model alph\r");
	await shown("› alph");
	await click("Ctrl+G 管理常用");
	await shown("常用模型");
	await shown("→ ✓ alpha");
	terminal.type("tui-fixture beta");
	await shown("› tui-fixture beta");
	terminal.input("\x18");
	await shown("○ beta");
	terminal.input("\x01");
	await shown("✓ beta");
	terminal.input("\x03");
	await shown("✓ alpha");
	terminal.input("\x10");
	await shown("已选 3  ·");
	terminal.input("\x10");
	await shown("已选 0");
	terminal.input("\x1b");
	await shown("› alph");
	expect(defaults()?.enabled_models).toEqual(["tui-fixture/beta", "tui-fixture/alpha"]);
});

it("模型浮窗按内容增宽增高，筛选和缩放后留出四周边距并保持点击位置", async () => {
	const ids = Array.from({ length: 28 }, (_, i) => "local-" + i);
	await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: {
		"tui-fixture": { api: "openai-completions", baseUrl: model.url, apiKey: "fixture",
			models: [{ id: "test" }, ...ids.map(id => ({ id, name: "开发环境模型 " + id + "  " + "长名称".repeat(18) }))] },
	} }));
	await host.start(cwd);
	await shown("test:off");
	terminal.input("\x0c");
	await shown("选择模型");
	terminal.type("tui-fixture");
	await shown("› tui-fixture");
	function dimensions() {
		const rows = screen();
		const top = rows.findIndex(row => row.includes("╭─ 选择模型"));
		const bottom = rows.findIndex(row => row.includes("╰─"));
		const header = rows[top] ?? "";
		const start = visibleWidth(header.split("╭")[0] ?? "");
		const width = visibleWidth(header.slice(header.indexOf("╭"), header.indexOf("╮") + 1));
		expect(top).toBeGreaterThan(0);
		expect(bottom).toBeLessThan(terminal.height - 1);
		expect(start).toBeGreaterThan(0);
		expect(start + width).toBeLessThan(terminal.width);
		return { width, height: bottom - top + 1 };
	}
	const wide = dimensions();
	expect(wide.width).toBeGreaterThan(76);
	expect(screen().filter(row => row.includes("[tui-fixture]")).length).toBeGreaterThan(10);
	terminal.width = 64;
	terminal.height = 18;
	terminal.resize();
	await expect.poll(() => screen().length).toBe(18);
	const narrow = dimensions();
	expect(narrow.width).toBeLessThan(wide.width);
	expect(narrow.height).toBeLessThan(wide.height);
	terminal.type(" local-27");
	await shown("→   local-27");
	expect(dimensions().height).toBeLessThan(narrow.height);
	await click("→   local-27");
	await shown("tui-fixture/local-27");
});

it("筛选工具后连续切换，保留光标与查询，显式保存后仍能继续选择", async () => {
	await host.start(cwd);
	await shown("就绪");
	const count = () => Number(screen().at(-1)?.split(" ")[1]);
	const initial = count();
	await click(toolIcons.normal);
	await click("✓ grep");
	await shown("→ ○ grep");
	expect(count()).toBe(initial - 1);
	terminal.input(" ");
	await shown("→ ✓ grep");
	expect(count()).toBe(initial);
	terminal.type("read");
	await shown("› read");
	await click("✓ read");
	await shown("→ ○ read");
	expect(screen().join("\n")).toContain("› read");
	await click("Ctrl+S 保存默认");
	await expect.poll(() => screen().join("\n")).not.toContain("保存默认");
	expect(ui.hasOverlay()).toBe(true);
	terminal.input("\r");
	await shown("→ ✓ read");
	terminal.input("\x1b");
	await expect.poll(() => ui.hasOverlay()).toBe(false);
	await click("/tools");
	await shown("✓ read");
	await shown("保存默认");
	await click("○ codemode");
	await shown(toolIcons.codemode);
	terminal.input("\x1b");
	await expect.poll(() => ui.hasOverlay()).toBe(false);
	await click(contextIcon);
	await shown("对话轮次");
});

it("会话设置原位生效，从工具和模型服务返回时保留筛选与选中项", async () => {
	await host.start(cwd);
	await shown("就绪");
	terminal.type("/settings\r");
	await click("自动缩放图片");
	await shown("→ 自动缩放图片  关闭");
	terminal.input("\x1b[B");
	terminal.input("\r");
	await expect.poll(() => screen().join("\n")).toMatch(/→ 屏蔽图片 +开启/);
	terminal.type("…");
	await shown("› …");
	await click("工具开关…");
	await click("✓ grep");
	await shown("→ ○ grep");
	terminal.input("\x1b");
	await shown("→ 工具开关…");
	await shown("› …");
	await click("模型服务…");
	await click("Esc 返回");
	await shown("→ 模型服务…");
	await shown("› …");
	terminal.input("\x1b");
	await expect.poll(() => ui.hasOverlay()).toBe(false);
	terminal.type("/settings\r");
	await shown("自动缩放图片  关闭");
	await expect.poll(() => screen().join("\n")).toMatch(/屏蔽图片 +开启/);
	await click("模型服务…");
	await shown("Esc 返回");
	terminal.type("tui-fixture");
	await shown("› tui-fixture");
	await click("API Key");
	await shown("Enter API key");
	await shown("Esc 关闭");
	terminal.input("\x1b");
	await expect.poll(() => ui.hasOverlay()).toBe(false);
});

it("审批建议到达时保留用户已经选中的拒绝操作", async () => {
	await host.start(cwd);
	const dialogs = host.initial?.requireDialogs();
	if (!dialogs) throw new Error("缺少会话");
	const path = join(cwd, "test.txt");
	const request: FileApprovalRequest = { tool: "write", cwd, detail: { path, content: "test" },
		unit: { action: "write_file", target: { kind: "path", value: path }, remember: true } };
	const review = Promise.withResolvers<ReviewOpinion>();
	const answer = dialogs.approve(request, { kind: "ask", reason: "写入文件", items: [{ unit: request.unit, reason: "写入" }] },
		["Allow once", "Deny"], { review: { delay: 0, run: () => review.promise } });
	await shown("正在审查");
	terminal.input("\x1b[B");
	await shown("→ 拒绝");
	review.resolve({ decision: "allow", reason: "允许写入" });
	await shown("允许写入");
	terminal.input("\r");
	await expect(answer).resolves.toEqual({ kind: "denied" });
});

it("跟随终端调色板并修正低对比度文字，切换后未收到色表时退回 ANSI 索引", async () => {
	const original = getCapabilities();
	setCapabilities({ ...original, trueColor: true });
	try {
		const { theme } = ui;
		expect(theme.panel("内容")).toBe("内容");
		terminal.input("\x1b]10;#eeeeee\x07");
		terminal.input("\x1b]11;#000000\x07");
		const colors = ["#000000", "#ff8899", "#77ee88", "#222222", "#99ccff", "#ee99ff", "#66eeee", "#eeeeee"];
		for (const [index, color] of colors.concat(colors).entries()) terminal.input(`\x1b]4;${index};${color}\x07`);
		terminal.input("\x1b[?1;2c");
		await expect.poll(() => theme.accent("标题")).toContain("\x1b[38;2;153;204;255m");
		expect(theme.good("成功")).toContain("\x1b[38;2;119;238;136m");
		// 黑底上至少要达到 #757575，灰字的对比度才有 4.5:1。
		const gray = theme.warning("警告").match(/\x1b\[38;2;(\d+);\1;\1m/);
		expect(Number(gray?.[1])).toBeGreaterThanOrEqual(117);
		expect(theme.success("结果")).not.toEqual(theme.failure("结果"));
		const panel = theme.panel("内容");
		expect(panel).toContain("\x1b[48;2;");
		expect(panel).not.toContain("\x1b[48;2;0;0;0m");
		terminal.input("\x1b[?997;2n");
		terminal.input("\x1b]10;#88aacc\x07");
		terminal.input("\x1b]11;#000000\x07");
		terminal.input("\x1b[?1;2c");
		await expect.poll(() => theme.accent("标题")).toContain("\x1b[38;5;4m");
		expect(theme.panel("内容")).not.toEqual(panel);
		expect(theme.panel("内容")).toContain("\x1b[48;2;");
	} finally { setCapabilities(original); }
});

it("终端切换明暗配色时保留模型筛选和草稿，浮窗与侧栏的关闭图标均可点击", async () => {
	function background(hex: string) {
		terminal.input("\x1b]11;" + hex + "\x07");
		terminal.input("\x1b[?1;2c");
	}
	background("#17191e");
	await host.start(cwd);
	await shown("就绪");
	await click("\uea76");
	await expect.poll(() => screen().join("")).not.toContain("新建会话");
	terminal.type("保留草稿");
	await click("tui-fixture/test");
	await shown("选择模型");
	terminal.type("tui-fixture");
	await shown("✓ test");
	const selected = () => ui.getScreenLines().find(row => stripTerminalSequences(row).includes("✓ test"));
	const dark = selected();
	expect(dark).toContain("\x1b[48;");
	terminal.input("\x1b[?997;2n");
	background("#fafafa");
	await expect.poll(selected).not.toEqual(dark);
	expect(selected()).toContain("\x1b[48;");
	await click("\uea76");
	await expect.poll(() => ui.hasOverlay()).toBe(false);
	expect(screen().join("")).toContain("保留草稿");
});

it.each(["kitty", null] as const)("恢复历史时用户和工具图片按终端能力内联显示，协议 %s", async images => {
	function image(color: string) {
		const canvas = createCanvas(256, 16);
		const ctx = canvas.getContext("2d");
		ctx.fillStyle = color;
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		return { type: "image", mimeType: "image/png", data: canvas.toBuffer("image/png").toString("base64") } as const;
	}
	const photo = image("red"), preview = image("blue");
	const manager = SessionManager.create(cwd);
	manager.appendSessionInfo("图像会话");
	manager.appendMessage({ role: "user", timestamp: 1, content: [{ type: "text", text: "比较两张图" }, photo] });
	manager.appendMessage(assistant([{ ...call, arguments: { path: "preview.png" } }]));
	manager.appendMessage({ ...result, content: [{ type: "text", text: "读取图片" }, preview] });
	manager.appendMessage(assistant([{ type: "text", text: "图片说明\n\n".repeat(22) + "比较完成" }], "stop"));

	// 全屏渲染器在进入备用屏幕时确定图片协议。
	ui.stop({ preserveScreen: true });
	const original = getCapabilities();
	setCapabilities({ ...original, images, trueColor: true });
	const write = vi.spyOn(ui.terminal, "write");
	try {
		ui.start();
		await host.start(cwd);
		await click("图像会话");
		await shown("比较完成");
		expect(screen().join("\n")).not.toContain("比较两张图");
		for (let i = 0; i < 3; i++) terminal.input("\x1b[5~");
		await shown("比较两张图");
		await shown("preview.png");
		expect(screen().join("\n")).not.toContain("读取图片");
		await click("preview.png");
		await shown("读取图片");
		if (images === "kitty") {
			await expect.poll(() => ui.getScreenLines().filter(row => row.includes("\x1b_Ga=T"))).toHaveLength(2);
			for (const row of ui.getScreenLines().filter(row => row.includes("\x1b_Ga=T"))) expect(row).toContain("│");
			const output = write.mock.calls.map(([text]) => text).join("");
			for (const { data } of [photo, preview]) expect(output).toContain(`;${data}\x1b\\`);
		} else {
			for (const rgb of ["255;0;0", "0;0;255"]) {
				await expect.poll(() => ui.getScreenLines().some(row => row.includes(rgb) && row.includes("▀"))).toBe(true);
			}
			expect(ui.getScreenLines().join("")).not.toContain("\x1b_G");
		}
		const text = screen().join("\n");
		expect(text).toContain("比较两张图");
		expect(text).toContain("读取图片");
		for (const { data } of [photo, preview]) expect(text).not.toContain(data);
		await click("tui-fixture/test:off");
		await shown("选择模型");
		terminal.input("\x1b");
		await expect.poll(() => screen().join("\n")).not.toContain("选择模型");
		expect(ui.getScreenLines().filter(row => row.includes(images ? "\x1b_G" : "▀")).length).toBeGreaterThanOrEqual(2);
	} finally {
		write.mockRestore();
		setCapabilities(original);
	}
});
