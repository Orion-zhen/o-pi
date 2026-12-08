import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { SessionManager, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import { plainTheme } from "../../../src/gui/host/session/theme.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CliRemoteWorkspace } from "../../../src/harness/remote-workspaces/cli/run.ts";
import { registerExtension } from "../../helpers/extension.ts";
import { deferred } from "../../helpers/async.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("opi-tui-session-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR");
const cleanups: (() => Promise<unknown>)[] = [];
const math = {
	installMathMarkdownRenderer: vi.fn(),
	supportsDisplayMathImages: () => true,
	warmDisplayMathRenderer: vi.fn(async () => {}),
};

beforeEach(() => {
	setTestHome(temp.path);
	process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	vi.resetModules();
	vi.resetAllMocks();
	vi.doMock("../../../src/tui/chat/math/markdown.ts", () => math);
});
afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
	vi.doUnmock("../../../src/tui/chat/math/markdown.ts");
	vi.restoreAllMocks();
	vi.useRealTimers();
});

async function createHost(mode: "tui" | "rpc" | "print", workspace?: CliRemoteWorkspace) {
	const { default: extension } = await import("../../../src/tui/shell/extension.ts");
	let name = "initial";
	const { handlers } = registerExtension(pi => extension(pi, workspace), {
		getThinkingLevel: () => "off", getSessionName: () => name,
		getAllTools: () => [{ name: "read" }, { name: "edit" }], getActiveTools: () => ["read"],
	});
	const ui = {
		theme: { fg: (_name: string, text: string) => text, bg: (_name: string, text: string) => text },
		notify: vi.fn(), setTitle: vi.fn(), setStatus: vi.fn(), setWorkingIndicator: vi.fn(),
		setHeader: vi.fn<ExtensionUIContext["setHeader"]>(),
		setFooter: vi.fn<ExtensionUIContext["setFooter"]>(),
		setEditorComponent: vi.fn<ExtensionUIContext["setEditorComponent"]>(),
		getEditorComponent: (): ReturnType<ExtensionUIContext["getEditorComponent"]> => ui.setEditorComponent.mock.calls.at(-1)?.[0],
	};
	let idle = true;
	const ctx = {
		cwd: temp.path, mode, ui, model: undefined,
		modelRegistry: { isUsingOAuth: () => false, getAvailable: () => [] },
		sessionManager: SessionManager.inMemory(temp.path), getContextUsage: () => undefined,
		isIdle: () => idle, hasPendingMessages: () => false,
	};
	const emit = async (event: string, data = {}) => {
		if (event === "agent_start") idle = false;
		if (event === "agent_settled") idle = true;
		await handlers.get(event)?.(data, ctx);
		if (event === "session_shutdown") handlers.clear();
	};
	cleanups.push(() => emit("session_shutdown"));
	return { ui, emit, rename(value: string) { name = value; } };
}

async function start(mode: "tui" | "rpc" | "print" = "tui", workspace?: CliRemoteWorkspace, reason: "startup" | "reload" = "startup") {
	const host = await createHost(mode, workspace);
	await host.emit("session_start", { reason });
	return host;
}

it("标题、运行和审批状态随会话更新，退出恢复界面", async () => {
	const { ui, emit, rename } = await start();
	rename("检查变更");
	await emit("session_info_changed");
	expect(ui.setTitle.mock.lastCall?.[0]).toContain("检查变更");
	expect(ui.setStatus.mock.lastCall?.[1]).toContain("ready");
	await emit("agent_start");
	expect(ui.setStatus.mock.lastCall?.[1]).toContain("running");
	await emit("ui_prompt_start");
	expect(ui.setStatus.mock.lastCall?.[1]).toContain("waiting");
	await emit("ui_prompt_end");
	expect(ui.setStatus.mock.lastCall?.[1]).toContain("running");
	await emit("agent_settled");
	expect(ui.setStatus.mock.lastCall?.[1]).toContain("ready");
	await emit("session_shutdown");
	expect(ui.setHeader.mock.lastCall).toEqual([undefined]);
	expect(ui.setFooter.mock.lastCall).toEqual([undefined]);
	expect(ui.getEditorComponent()).toBeUndefined();
	expect(ui.setStatus.mock.lastCall?.[1]).toBeUndefined();
});

it("从全屏首页进入聊天后，页脚显示当前工具数，标题显示 Git 分支", async () => {
	const { ui, emit } = await start();
	const tui = new TuiAltScreen(new ProcessTerminal());
	const footer = ui.setFooter.mock.lastCall?.[0]?.(tui, plainTheme, {
		getGitBranch: () => "main", getAvailableProviderCount: () => 0,
		getExtensionStatuses: () => new Map(), onBranchChange: () => () => {},
	});
	expect(footer?.render(120).join(" ")).toContain("O Pi v");
	await emit("agent_start");
	expect(ui.setHeader.mock.lastCall).toEqual([undefined]);
	expect(ui.setTitle.mock.lastCall?.[0]).toContain("main");
	expect(footer?.render(120).join(" ")).toContain("tools 1/2");
});

it("启动中退出后不安装界面", async () => {
	const { ui, emit } = await createHost("tui");
	const starting = emit("session_start", { reason: "startup" });
	await emit("session_shutdown");
	await starting;
	expect(ui.setEditorComponent).not.toHaveBeenCalled();
	expect(ui.setTitle).not.toHaveBeenCalled();
});

it("读取历史时退出，不再安装编辑器或重绘", async () => {
	const { UserHistoryStore } = await import("../../../src/harness/storage/user-history.ts");
	const reading = deferred<void>();
	const resume = deferred<void>();
	vi.spyOn(UserHistoryStore.prototype, "load").mockImplementation(async () => {
		reading.resolve();
		await resume.promise;
		return [];
	});
	const { ui, emit } = await createHost("tui");
	const starting = emit("session_start", { reason: "startup" });
	await reading.promise;
	await emit("session_shutdown");
	const titles = ui.setTitle.mock.calls.length;
	resume.resolve();
	await starting;
	expect(ui.setEditorComponent).not.toHaveBeenCalled();
	expect(ui.setTitle).toHaveBeenCalledTimes(titles);
});

it("SSH 分支查询期间退出，过期结果不覆盖标题", async () => {
	const requested = deferred<AbortSignal>();
	const branch = deferred<{ code: number; output: string }>();
	const { ui, emit } = await createHost("tui", {
		target: { protocol: "ssh", authority: "devbox", path: "/srv/app" },
		worktreeGit: (_args, signal) => { requested.resolve(signal); return branch.promise; },
	});
	const starting = emit("session_start", { reason: "startup" });
	const signal = await requested.promise;
	await emit("agent_start");
	expect(ui.setStatus.mock.lastCall?.[1]).toContain("running");
	await emit("session_shutdown");
	expect(signal.aborted).toBe(true);
	const titles = ui.setTitle.mock.calls.length;
	branch.resolve({ code: 0, output: "old" });
	await starting;
	expect(ui.setTitle).toHaveBeenCalledTimes(titles);
});

it("SSH 标题显示远端主机、目录和分支", async () => {
	const { ui } = await start("tui", { target: { protocol: "ssh", authority: "devbox", path: "/srv/app" }, worktreeGit: async () => ({ code: 0, output: "topic\n" }) });
	expect(ui.setTitle.mock.lastCall?.[0]).toMatch(/devbox:\/srv\/app.*topic/u);
});

it.each(["rpc", "print"] as const)("%s 不安装终端界面", async (mode) => {
	const { ui } = await start(mode);
	expect(ui.getEditorComponent()).toBeUndefined();
	expect(ui.setTitle.mock.calls).toEqual([]);
});

it("配置错误可修复，停用增强后不覆盖现有界面", async () => {
	const file = path.join(temp.path, "agent", "configs", "tui.jsonc");
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, '{"enabled":"invalid"}');
	await expect(start()).rejects.toMatchObject({ name: "ConfigError", details: {
		path: file, errors: expect.arrayContaining([expect.objectContaining({ path: "/enabled", keyword: "type" })]),
	} });
	await writeFile(file, '{"chrome":{"working_indicator":"off"}}');
	const { ui, emit } = await start();
	expect(ui.getEditorComponent()).toBeTypeOf("function");
	expect(ui.setWorkingIndicator).toHaveBeenLastCalledWith({ frames: [] });
	await writeFile(file, '{"enabled":false}');
	await emit("session_shutdown", { reason: "reload" });
	expect(ui.getEditorComponent()).toBeUndefined();
	const next = await start("tui", undefined, "reload");
	await next.emit("session_shutdown");
	for (const setter of [next.ui.setEditorComponent, next.ui.setTitle, next.ui.setHeader, next.ui.setFooter, next.ui.setStatus, next.ui.setWorkingIndicator]) {
		expect(setter).not.toHaveBeenCalled();
	}
});

it("启动后立即提问，等回复结束再启用数学渲染，退出时停用", async () => {
	vi.useFakeTimers();
	const { emit } = await start();
	await emit("agent_start");
	await vi.advanceTimersByTimeAsync(1000);
	expect(math.installMathMarkdownRenderer).not.toHaveBeenCalled();
	await emit("agent_settled");
	await vi.advanceTimersByTimeAsync(1000);
	expect(math.installMathMarkdownRenderer).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true }));
	await emit("session_shutdown");
	expect(math.installMathMarkdownRenderer).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
});

it("数学后端预热期间重载，预热完成后不重绘旧会话", async () => {
	vi.useFakeTimers();
	const pending = deferred<void>();
	math.warmDisplayMathRenderer.mockImplementation(() => pending.promise);
	const { emit, ui } = await start();
	await vi.advanceTimersByTimeAsync(1000);
	expect(math.warmDisplayMathRenderer).toHaveBeenCalled();
	await emit("session_shutdown", { reason: "reload" });
	await start("tui", undefined, "reload");
	ui.setStatus.mockClear();
	pending.resolve();
	await vi.advanceTimersByTimeAsync(0);
	expect(ui.setStatus).not.toHaveBeenCalled();
});

it("数学后端失败不影响会话，重载不重复警告", async () => {
	vi.useFakeTimers();
	math.warmDisplayMathRenderer.mockRejectedValue(new Error("renderer unavailable"));
	const { emit, ui } = await start();
	await vi.advanceTimersByTimeAsync(1000);
	expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("renderer unavailable"), "warning");
	await emit("session_shutdown", { reason: "reload" });
	const next = await start("tui", undefined, "reload");
	await vi.advanceTimersByTimeAsync(1000);
	expect(next.ui.notify).not.toHaveBeenCalled();
	expect(math.warmDisplayMathRenderer).toHaveBeenCalledTimes(1);
});
