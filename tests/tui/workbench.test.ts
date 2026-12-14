import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getCapabilities, getCellDimensions, setCapabilities, setCellDimensions, stripTerminalSequences } from "@earendil-works/pi-tui";
import { createCanvas } from "@napi-rs/canvas";
import { assert, expect, it, onTestFinished, vi } from "vitest";
import { SessionManager } from "../../src/harness/session/history/manager.ts";
import { closeIcon, contextIcon, toolIcons } from "../../src/tui/ui/theme.ts";
import type { ModelResponse } from "../helpers/model-server.ts";
import { configureModel } from "../helpers/model-fixture.ts";
import { storeSession } from "../helpers/session-fixture.ts";
import { assistant, call, result } from "../helpers/transcript-fixtures.ts";
import { writeConfigs } from "../helpers/configs.ts";
import { agentDir, click, cwd, host, model, reply, screen, shown, start, terminal, ui } from "./helpers.ts";

it("首次连接时保留加载期间输入的草稿", async () => {
	const opening = start();
	terminal.type("尚未就绪时输入");
	await opening;
	expect(screen().at(-3)).toContain("尚未就绪时输入");
	terminal.input("\r");
	await shown("已收到问题");
	expect(model.requests[0]?.messages.at(-1)?.content).toEqual([{ type: "text", text: "尚未就绪时输入" }]);
});

it("答复项目信任后，顶栏显示会话名、工作目录和 Git 分支，回车提交消息", async () => {
	execFileSync("git", ["init", "-q", "-b", "tui-branch"], { cwd, windowsHide: true });
	await writeConfigs(agentDir, { resources: { default_project_trust: "ask" } });
	await mkdir(join(cwd, ".pi"));
	await writeFile(join(cwd, ".pi", "APPEND_SYSTEM.md"), "TUI_PROJECT_INSTRUCTION");
	await Promise.all([start(), click("仅本次信任")]);
	terminal.type("/system\r");
	await shown("系统提示词");
	terminal.input("\x1b");
	terminal.type("/name\r");
	await shown("会话名称");
	terminal.type("终端会话\r");
	await expect.poll(() => screen()[0]).toMatch(/终端会话.*project.*tui-branch.*就绪/);
	terminal.type("测试问题\r");
	await shown("已收到问题");
	const request = model.requests.find(req => req.tools);
	expect(JSON.stringify(request?.messages)).toContain("TUI_PROJECT_INSTRUCTION");
	expect(request?.messages.at(-1)?.content).toEqual([{ type: "text", text: "测试问题" }]);
});

it("流式回复完成后只显示一次正文，支持展开和隐藏思考", async () => {
	await configureModel(agentDir, model.url, "tui-fixture", { reasoning: true });
	const chunks = ["分段", "回复", "第一行", "和", "第二行", "全部完成"];
	reply.mockReturnValueOnce({ thinking: "读取\n分析\n归纳\n思考末行", text: chunks.join(""), chunks, intervalMs: 100 });
	await start();
	terminal.type("开始输出\r");
	await shown("分段回复");
	expect(screen()[0]).toContain("运行中");
	await shown("就绪");
	expect(screen().filter(row => row.includes(chunks.join("")))).toHaveLength(1);
	expect(screen().join("")).not.toContain("思考末行");
	await click("展开思考");
	await shown("思考末行");
	terminal.input("\x14");
	await shown("› 展开思考");
	expect(screen().join("")).not.toContain("思考末行");
	await click("› 展开思考");
	await shown("思考末行");
	await click("收起思考");
	await shown("› 展开思考");
	terminal.input("\x14");
	await shown("思考末行");
});

it("从历史会话复制回复，缩放侧栏后新建会话，切回时恢复草稿", async () => {
	await storeSession({ cwd, agentDir, provider: "tui-fixture", name: "上次对话" });
	await start();
	await click("上次对话");
	await shown("历史回复");
	terminal.type("/copy\r");
	await expect.poll(() => terminal.writes).toContain(`\x1b]52;c;${Buffer.from("历史回复").toString("base64")}\x07`);
	await click("统计");
	await shown("对话轮次");
	expect(ui.hasOverlay()).toBe(false);
	terminal.resize(80);
	await expect.poll(() => ui.hasOverlay()).toBe(true);
	await shown("对话轮次");
	await click("分支");
	await shown("你 历史问题");
	terminal.resize(128);
	await expect.poll(() => ui.hasOverlay()).toBe(false);
	await shown("你 历史问题");
	await click("会话");
	terminal.input("\x1b");
	terminal.type("尚未发出的草稿");
	await click("新建会话");
	await shown("未命名会话");
	terminal.input("\x1f");
	terminal.type("新草稿");
	await shown("新草稿");
	expect(screen().join("\n")).not.toContain("尚未发出的草稿");
	expect(screen().join("\n")).not.toContain("历史回复");
	await click("上次对话");
	await shown("尚未发出的草稿");
});

it("遥测只在独立浮窗中打开，关闭后保留统计页签", async () => {
	await start();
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

it("补全命令打开窄屏统计，直接输入时收起面板并回到草稿", async () => {
	terminal.resize(72);
	await start();
	terminal.type("/sta");
	await shown("/stats");
	terminal.input("\t");
	terminal.input("\r");
	await shown("对话轮次");
	expect(ui.hasOverlay()).toBe(true);
	terminal.type("下一条消息");
	await shown("下一条消息");
	expect(ui.hasOverlay()).toBe(false);
});

it("/thinking 可打开选择器或直接指定档位，Shift+Tab 切换时保留草稿", async () => {
	await configureModel(agentDir, model.url, "tui-fixture", { reasoning: true, settings: { default_thinking_level: "medium" } });
	await start();
	terminal.type("/thinking\r");
	await shown("→ ✓ medium");
	terminal.type("high\r");
	await shown("test:high");
	terminal.type("/thinking low\r");
	await shown("test:low");
	terminal.type("保留输入");
	terminal.input("\x1b[Z");
	await shown("test:medium");
	expect(screen().at(-3)).toContain("保留输入");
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
	await start();
	await shown("test:medium");
	terminal.input("\x0c");
	await shown("→ ✓ test");
	terminal.type("second");
	await shown("无匹配项");
	terminal.input("\t");
	await shown("另一模型");
	terminal.resize(64, 18);
	await expect.poll(() => screen().length).toBe(18);
	await click("[second]");
	terminal.resize(128, 32);
	await shown("second/test:medium");
	expect(ui.snapshot?.defaultModel.provider).toBe("tui-fixture");
	terminal.input("\x0c");
	await shown("选择模型");
	terminal.input("\t");
	await expect.poll(() => screen().find(row => row.includes("→ ✓ test"))).toContain("[second]");
	terminal.input("\x13");
	await expect.poll(() => ui.snapshot?.defaultModel.provider).toBe("second");
	await click("medium");
	await shown("思考级别");
	terminal.type("high");
	terminal.input("\x13");
	await expect.poll(() => ui.snapshot?.defaultModel.thinking).toBe("high");
	await shown("second/test:high");
});

it("循环切换跳过不可用的常用模型，全选时保留它并按目录顺序追加其他模型", async () => {
	const service = { api: "openai-completions", baseUrl: model.url, apiKey: "fixture", models: [{ id: "test" }] };
	await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: {
		"tui-fixture": service, zebra: service, alpha: service,
	} }));
	await writeConfigs(agentDir, { model: { default_provider: "tui-fixture", default_model: "test", enabled_models: ["tui-fixture/test", "missing/other"] } });
	await start();
	terminal.input("\x10");
	await shown("没有其他可切换的模型");
	terminal.type("/scoped-models\r");
	await shown("已选 2");
	terminal.input("\x01");
	await expect.poll(() => ui.snapshot?.scopedModels).toEqual(["tui-fixture/test", "missing/other", "zebra/test", "alpha/test"]);
});

it("管理常用模型时可连续勾选、排序和保存，选用与循环切换保留草稿和启动默认值", async () => {
	await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: {
		"tui-fixture": { api: "openai-completions", baseUrl: model.url, apiKey: "fixture",
			models: [{ id: "test" }, { id: "alpha" }, { id: "beta" }] },
	} }));
	await start();
	await shown("test:off");
	terminal.type("/scoped-models\r");
	await shown("常用模型");
	terminal.type("tui-fixture");
	await click("○ alpha");
	await shown("→ ✓ alpha");
	await click("○ beta");
	await shown("→ ✓ beta");
	await shown("未保存");
	terminal.input("\x1b[1;3A");
	await expect.poll(() => screen().join("\n")).toMatch(/→ ✓ beta[\s\S]*✓ alpha/);
	await click("Ctrl+S 保存常用");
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
	expect(ui.snapshot?.defaultModel.id).toBe("test");
	terminal.input("\x03");
	terminal.type("/model tui-fixture/test\r");
	await shown("test:off");
	terminal.type("/model alph\r");
	await shown("› alph");
	await click("Ctrl+G 管理常用");
	await shown("常用模型");
	await shown("→ ✓ alpha");
	terminal.input("\x10");
	await shown("已选 3");
	terminal.input("\x1b");
	await shown("› alph");
});

it("筛选工具后连续切换，保留光标与查询，显式保存后仍能继续选择", async () => {
	await start();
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

it("修改会话设置，从工具返回时保留筛选，再打开模型服务登录", async () => {
	await start();
	terminal.type("/settings\r");
	await click("自动缩放图片");
	await shown("→ 自动缩放图片  关闭");
	terminal.input("\x1b[B");
	terminal.input("\r");
	await expect.poll(() => screen().join("\n")).toMatch(/→ 屏蔽图片 +开启/);
	terminal.type("工具");
	await shown("› 工具");
	await click("工具开关…");
	await click("✓ grep");
	await shown("→ ○ grep");
	terminal.input("\x1b");
	await shown("→ 工具开关…");
	await shown("› 工具");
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

it("审批弹窗显示前忽略回车，建议到达时保留用户选中的拒绝操作", async () => {
	// 工作区不能落入免审批的临时目录。
	const tmp = join(agentDir, "tmp");
	await mkdir(tmp);
	for (const key of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(key, tmp);
	onTestFinished(() => { vi.unstubAllEnvs(); });
	await writeFile(join(agentDir, "configs/approval-gate.jsonc"), JSON.stringify({
		ai_review: { enabled: true }, tools: { write: { default_action: "ask" } },
	}));
	const review = Promise.withResolvers<ModelResponse>();
	reply.mockReturnValueOnce({ tool: "write", args: { path: "notes.txt", content: "草稿" } })
		.mockReturnValueOnce(review.promise).mockReturnValueOnce({ text: "已取消写入" });
	await start();
	assert.isDefined(host.initial);
	const unsubscribe = host.initial.subscribe(event => {
		if (event.type !== "dialogs" || !event.value.length) return;
		unsubscribe();
		terminal.input("\r");
	}, undefined);
	terminal.type("写入 notes.txt\r");
	try {
		await shown("正在审查");
		terminal.input("\x1b[B");
		terminal.input("\x1b[B");
		await shown("→ 拒绝");
	} finally { review.resolve({ tool: "submit_review", args: { decision: "allow", reason: "允许写入" } }); }
	await shown("允许写入");
	terminal.input("\r");
	await shown("已取消写入");
	await expect(readFile(join(cwd, "notes.txt"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("终端切换明暗配色时保留模型筛选和草稿，浮窗与侧栏的关闭图标均可点击", async () => {
	function background(hex: string) {
		terminal.input("\x1b]11;" + hex + "\x07");
		terminal.input("\x1b[?1;2c");
	}
	const opening = start();
	background("#17191e");
	await opening;
	await click(closeIcon);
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
	await click(closeIcon);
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
	manager.appendMessage({ ...result, details: { path: "preview.png", media_type: "image", mime_type: "image/png" },
		content: [{ type: "text", text: "Read image file [image/png]" }, preview] });
	manager.appendMessage(assistant([{ type: "text", text: "图片说明\n\n".repeat(22) + "比较完成" }], "stop"));

	const original = getCapabilities(), cells = getCellDimensions();
	onTestFinished(() => {
		setCapabilities(original);
		setCellDimensions(cells);
	});
	setCapabilities({ ...original, images, trueColor: true });
	setCellDimensions({ widthPx: 9, heightPx: 18 });
	await start();
	await click("图像会话");
	await shown("比较完成");
	expect(screen().join("")).not.toContain("比较两张图");
	for (let i = 0; i < 3; i++) terminal.input("\x1b[5~");
	await shown("比较两张图");
	await click("preview.png");
	await shown("Read image file [image/png]");
	if (images === "kitty") {
		const pictures = () => ui.getScreenLines().filter(row => row.includes("\x1b_Ga=T"));
		await expect.poll(pictures).toHaveLength(2);
		for (const row of pictures()) {
			expect(row).toContain("│");
			expect(row).toContain("c=64,r=2,");
		}
		const output = terminal.writes.join("");
		for (const { data } of [photo, preview]) expect(output).toContain(`;${data}\x1b\\`);
		// 终端迟报单元格尺寸，已显示的图片应按实际比例重排。
		terminal.input("\x1b[6;15;10t");
		await expect.poll(() => pictures().filter(row => row.includes("c=64,r=3,"))).toHaveLength(2);
	} else {
		for (const rgb of ["255;0;0", "0;0;255"]) {
			await expect.poll(() => ui.getScreenLines().some(row => row.includes(rgb) && row.includes("▀"))).toBe(true);
		}
	}
	await click("tui-fixture/test:off");
	await shown("选择模型");
	terminal.input("\x1b");
	await expect.poll(() => screen().join("")).not.toContain("选择模型");
	expect(ui.getScreenLines().filter(row => row.includes(images ? "\x1b_G" : "▀")).length).toBeGreaterThanOrEqual(2);
});
