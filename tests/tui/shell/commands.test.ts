import { copyFile, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProcessTerminal, TuiMainScreen } from "@earendil-works/pi-tui";
import { beforeEach, expect, it, vi } from "vitest";
import { SessionManager } from "../../../src/harness/session/manager.ts";
import { terminalCommands } from "../../../src/tui/commands.ts";
import { CustomEditor } from "../../../src/tui/components/custom-editor.ts";
import { KeybindingsManager } from "../../../src/tui/editor/keybindings.ts";
import { getEditorTheme, initTheme } from "../../../src/tui/theme/theme.ts";
import { useTempDir, useTestConfigs } from "../../helpers/lifecycle.ts";
import { openTestSession } from "../../helpers/session.ts";

const temp = useTempDir("opi-commands-");
useTestConfigs();
beforeEach(() => initTheme("dark", false));

async function commands() {
	const runtime = await openTestSession(SessionManager.create(temp.path, temp.path));
	const finish = vi.fn<(next?: SessionManager) => void>();
	const select = vi.fn<(title: string, options: string[]) => Promise<string | undefined>>();
	const command = terminalCommands(runtime, {
		notify() {}, select, async input() { return undefined; }, async custom() { throw new Error("Unexpected dialog"); },
	}, new AbortController().signal, finish, () => {}, () => {});
	const source = SessionManager.create(join(temp.path, "gone"), temp.path);
	source.appendMessage({ role: "user", content: "previous", timestamp: 1 });
	const file = source.getSessionFile();
	if (!file) throw new Error("Missing session file");
	return { runtime, finish, select, command, source, file };
}

it("失效工作目录可取消或在当前目录创建副本，原文件保持不变", async () => {
	const { runtime, finish, select, command, source, file } = await commands();
	try {
		const original = await readFile(file, "utf8");
		const before = await readdir(temp.path);
		select.mockResolvedValueOnce("Cancel").mockImplementationOnce(async (_, choices) => choices.find(c => c.startsWith("Fork into ")));
		await command("resume", file);
		expect(finish).not.toHaveBeenCalled();
		expect(await readdir(temp.path)).toEqual(before);
		await command("resume", file);
		const next = finish.mock.lastCall?.[0];
		expect(next?.getSessionId()).not.toBe(source.getSessionId());
		expect(next?.getCwd()).toBe(temp.path);
		expect(next?.getBranch()).toEqual(source.getBranch());
		expect(await readFile(file, "utf8")).toBe(original);
	} finally { await runtime.dispose(); }
});

it("导入失败后仍能打开带引号的空格路径和未引用的撇号路径", async () => {
	const { runtime, finish, command, source, file } = await commands();
	try {
		await expect(command("import", join(temp.path, "missing.jsonl"))).rejects.toThrow();
		expect(finish).not.toHaveBeenCalled();
		for (const [name, quote] of [["a b.jsonl", '"'], ["c d.jsonl", "'"], ["it's.jsonl", ""]] as const) {
			const path = join(temp.path, name);
			await copyFile(file, path);
			finish.mockClear();
			await command("import", quote + path + quote);
			expect(finish.mock.lastCall?.[0]?.getBranch()).toEqual(source.getBranch());
		}
	} finally { await runtime.dispose(); }
});

it("编辑器读取旧快捷键名，重载后优先使用新键名", async () => {
	const file = join(temp.path, "keybindings.json");
	await writeFile(file, JSON.stringify({ cycleModelForward: "ctrl+g" }));
	const keys = KeybindingsManager.create(temp.path);
	const tui = new TuiMainScreen(new ProcessTerminal());
	tui.requestRender = () => {};
	const editor = new CustomEditor(tui, getEditorTheme(), keys);
	const cycle = vi.fn();
	editor.onAction("app.model.cycleForward", cycle);
	editor.handleInput("\x07");
	expect(cycle).toHaveBeenCalledOnce();
	await writeFile(file, JSON.stringify({ "app.model.cycleForward": "ctrl+b", cycleModelForward: "ctrl+g" }));
	keys.reload();
	editor.handleInput("\x07");
	expect(cycle).toHaveBeenCalledOnce();
	editor.handleInput("\x02");
	expect(cycle).toHaveBeenCalledTimes(2);
});
