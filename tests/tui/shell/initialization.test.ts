import { afterEach, beforeEach, expect, it, vi } from "vitest";

const math = {
	installMathMarkdownRenderer: vi.fn(),
	supportsDisplayMathImages: () => true,
	warmDisplayMathRenderer: vi.fn(async () => {}),
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.resetModules();
	vi.resetAllMocks();
	vi.doMock("../../../src/tui/chat/math/markdown.ts", () => math);
});
afterEach(() => {
	vi.doUnmock("../../../src/tui/chat/math/markdown.ts");
	vi.useRealTimers();
});

async function start(isIdle = () => true) {
	const { MathInitialization } = await import("../../../src/tui/chat/math/initialization.ts");
	const notify = vi.fn(), redraw = vi.fn();
	const init = new MathInitialization({ ui: { notify }, isIdle, hasPendingMessages: () => false },
		{ enabled: true, max_width_cells: 72, max_height_cells: 18, svg_scale: 2, foreground: "#d4d4d4" }, redraw);
	init.schedule();
	return { init, notify, redraw };
}

it("启动后立即提问，等回复结束再启用数学渲染，退出时停用", async () => {
	let idle = false;
	const { init } = await start(() => idle);
	await vi.advanceTimersByTimeAsync(1000);
	expect(math.installMathMarkdownRenderer).not.toHaveBeenCalled();
	idle = true;
	init.schedule();
	await vi.advanceTimersByTimeAsync(1000);
	expect(math.installMathMarkdownRenderer).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true }));
	init.dispose();
	expect(math.installMathMarkdownRenderer).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
});

it("数学后端预热期间切换会话，预热完成后不重绘旧会话", async () => {
	const pending = Promise.withResolvers<void>();
	math.warmDisplayMathRenderer.mockImplementation(() => pending.promise);
	const { init, redraw } = await start();
	await vi.advanceTimersByTimeAsync(1000);
	expect(math.warmDisplayMathRenderer).toHaveBeenCalled();
	init.dispose();
	const next = await start();
	pending.resolve();
	await vi.advanceTimersByTimeAsync(1000);
	expect(redraw).not.toHaveBeenCalled();
	expect(next.redraw).toHaveBeenCalledOnce();
	next.init.dispose();
});

it("数学后端失败不影响会话，重载不重复警告", async () => {
	math.warmDisplayMathRenderer.mockRejectedValue(new Error("renderer unavailable"));
	const { init, notify } = await start();
	await vi.advanceTimersByTimeAsync(1000);
	expect(notify).toHaveBeenCalledWith(expect.stringContaining("renderer unavailable"), "warning");
	init.dispose();
	const next = await start();
	await vi.advanceTimersByTimeAsync(1000);
	expect(next.notify).not.toHaveBeenCalled();
	expect(math.warmDisplayMathRenderer).toHaveBeenCalledTimes(1);
	next.init.dispose();
});
