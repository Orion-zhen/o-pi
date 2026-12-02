import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeAnimation } from "../../../../src/tui/views/home/animation.ts";
import { formatHomePage } from "../../../../src/tui/views/home/home.ts";
import { defaultTuiConfig, plainTheme, tuiSnapshot } from "../../shell/fixtures.ts";

const config = defaultTuiConfig().home;
let active: HomeAnimation | undefined;
function openHome(pointer_effects: typeof config.pointer_effects, requestRender = vi.fn()) {
	active = new HomeAnimation({ requestRender }, { ...config, motion: "off", pointer_effects });
	return active;
}
function leaveHome() {
	active?.dispose();
	active = undefined;
}
const input = (data: string) => process.stdin.emit("data", data);

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(process.stdin, "on").mockImplementation((event, listener) => {
		EventEmitter.prototype.on.call(process.stdin, event, listener);
		return process.stdin;
	});
});

afterEach(() => {
	leaveHome();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("Home 鼠标反馈", () => {
	it("关闭入场动画时仍识别分块点击和双击，离开首页后不再响应", () => {
		const requestRender = vi.fn();
		const home = openHome("click", requestRender);
		input("\x1b[<0;40");
		input(";10M");
		vi.advanceTimersByTime(500);
		expect(home.getFrame().pointer).toMatchObject({ kind: "press", x: 39, y: 9 });
		input("\x1b[<0;40;10m");
		expect(home.getFrame().pointer?.kind).toBe("ripple");
		vi.advanceTimersByTime(100);
		input("\x1b[<0;40;10M");
		input("\x1b[<0;40;10m");
		const page = formatHomePage(tuiSnapshot(), config, 40, ["my draft"], plainTheme(), { height: 14, tip: "", animation: home.getFrame() });
		expect(page.join("\n")).toContain("π O Pi");
		expect(page.map(line => line.trim())).toContain("my draft");
		expect(requestRender).toHaveBeenCalled();
		leaveHome();
		requestRender.mockClear();
		input("\x1b[<0;40;10M");
		vi.advanceTimersByTime(900);
		expect(requestRender).not.toHaveBeenCalled();
	});

	it("长按蓄力并在松开后结束动效，丢失释放事件也不会持续重绘", () => {
		const home = openHome("click-hold");
		input("\x1b[<0;24;7M");
		vi.advanceTimersByTime(500);
		expect(home.getFrame().pointer?.kind).toBe("charge");
		input("\x1b[<0;24;7m");
		expect(home.getFrame().pointer?.kind).toBe("explode");
		vi.advanceTimersByTime(900);
		expect(home.getFrame().pointer).toBeUndefined();
		input("\x1b[<0;24;7M");
		vi.advanceTimersByTime(6100);
		expect(home.getFrame().pointer).toBeUndefined();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("键入文本、滚动和拖选不触发点击反馈", () => {
		const home = openHome("click");
		input("hello");
		input("\x1b[<64;10;5M");
		input("\x1b[<2;10;5M");
		expect(home.getFrame().pointer).toBeUndefined();
		input("\x1b[<0;10;5M");
		input("\x1b[<32;15;5M");
		input("\x1b[<0;15;5m");
		expect(home.getFrame().pointer).toBeUndefined();
	});

	it("关闭鼠标反馈时不监听终端输入", () => {
		const listeners = process.stdin.listenerCount("data");
		openHome("off");
		expect(process.stdin.listenerCount("data")).toBe(listeners);
	});
});
