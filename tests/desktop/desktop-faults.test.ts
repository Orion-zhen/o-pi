import { readFile } from "node:fs/promises";
import path from "node:path";
import { BrowserWindow, clipboard, dialog } from "electron";
import { describe, expect, it, vi } from "vitest";
import { installDesktopFaults } from "../../src/desktop/diagnostics/faults.ts";
import { DesktopDiagnostics } from "../../src/desktop/diagnostics/recorder.ts";
import type { GuiDiagnostic } from "../../src/gui/shared/diagnostics/diagnostics.ts";
import { useTempDir } from "../helpers/lifecycle.ts";

vi.mock("electron", async () => {
	const { EventEmitter } = await import("node:events");
	return {
		app: { getVersion: () => "test-version" },
		clipboard: { writeText: vi.fn() },
		dialog: { showMessageBox: vi.fn(async () => ({ response: 1, checkboxChecked: false })) },
		BrowserWindow: class { webContents = new EventEmitter(); isDestroyed() { return false; } },
	};
});
const temp = useTempDir("opi-desktop-faults-");
const fault: GuiDiagnostic = {
	id: "report-1", at: 100, kind: "region", scope: "messages", message: "动画异常", stack: "Error: 动画异常\n at reply.js:1:2", componentStack: "\n at ReplyBreathing",
	sessionId: "session-1", lastAction: "prompt", lastEvent: "patch", deliveryId: 2, running: true, userAgent: "test-UA",
};

describe("桌面异常诊断", () => {
	it("调试时保存界面异常，回执关联时间线和日志位置", async () => {
		const log = new DesktopDiagnostics(path.join(temp.path, "gui-timing.jsonl"), true);
		const receive = installDesktopFaults(new BrowserWindow(), log);
		const receipt = await receive(fault);
		expect(receipt?.saved).toBe(true);
		expect(receipt?.file).toBe(log.file);
		expect(receipt?.environment).toContain("test-version");
		await log.close();
		const records: Record<string, unknown>[] = (await readFile(log.file, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
		expect(records.find((value) => value.phase === "gui_error")).toMatchObject({ ...fault, run: receipt?.run, generation: 0, environment: receipt?.environment });
	});
	it("渲染进程崩溃后可以复制退出原因和日志位置", async () => {
		const log = new DesktopDiagnostics(path.join(temp.path, "gui-timing.jsonl"), false);
		const window = new BrowserWindow();
		installDesktopFaults(window, log);
		window.webContents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 9 });
		await vi.waitFor(() => expect(clipboard.writeText).toHaveBeenCalledOnce());
		expect(dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.stringContaining("reason: crashed, exitCode: 9"), buttons: ["关闭提示", "复制诊断信息"] }));
		expect(clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining(log.file));
		await log.close();
		expect(await readFile(log.file, "utf8")).toContain('"kind":"renderer-exit"');
	});
	it("日志目录不可用时向界面报告渲染异常未保存", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const log = new DesktopDiagnostics(path.join(temp.path, "missing", "gui-timing.jsonl"), false);
			const receive = installDesktopFaults(new BrowserWindow(), log);
			const receipt = await receive({ ...fault, kind: "react-root", scope: "application" });
			expect(receipt?.saved).toBe(false);
			await log.close();
		} finally { error.mockRestore(); }
	});
});
