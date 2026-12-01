import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { KeybindingsManager } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js";
import { CustomEditor, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { CombinedAutocompleteProvider, ProcessTerminal, TuiMainScreen, type AutocompleteProvider } from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";
import { useTempDir } from "../../helpers/lifecycle.ts";
import { NodeNativeFileSystem } from "../../../src/harness/filesystem/platform/node/native-filesystem.ts";
import { installRemoteInput } from "../../../src/tui/editor/remote-input.ts";
import { readClipboardFilePaths } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/clipboard.js";

vi.mock("../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/clipboard.js", () => ({ readClipboardFilePaths: vi.fn(), readClipboardText: vi.fn() }));
const tmp = useTempDir("opi-remote-input-");
const workspace = (root = tmp.path) => ({ paths: path, root, homeDirectory: tmp.path, native: new NodeNativeFileSystem() });

function installEditor(site: Parameters<typeof installRemoteInput>[1] = workspace()) {
	let component: ReturnType<ExtensionUIContext["getEditorComponent"]>;
	let provider: AutocompleteProvider = new CombinedAutocompleteProvider([{ name: "tools", description: "tools" }], tmp.path);
	const notify = vi.fn();
	const install = installRemoteInput({
		getEditorComponent: () => component, setEditorComponent: f => { component = f; },
		addAutocompleteProvider: factory => { provider = factory(provider); }, notify,
	}, site);
	return {
		...install, notify,
		get component() { return component; },
		suggest: (input: string) => provider.getSuggestions([input], 0, input.length, { signal: new AbortController().signal }),
	};
}

it("路径补全查工作区，命令名仍由 SDK 补全", async () => {
	const root = path.join(tmp.path, "workspace");
	await mkdir(root);
	await writeFile(path.join(root, "remote marker"), "remote");
	const editor = installEditor(workspace(root));
	try {
		expect((await editor.suggest("read @rem"))?.items).toEqual([{ value: '@"remote marker"', label: "remote marker" }]);
		expect(await editor.suggest("read @missing/nope")).toBeNull();
		expect(editor.notify).not.toHaveBeenCalled();
		expect((await editor.suggest("/too"))?.items[0]?.value).toBe("tools");
	} finally { editor.dispose(); }
});

it("双引号文件名不占用 TUI 可插入的补全名额", async () => {
	const names = [...Array.from({ length: 40 }, (_, i) => `a"${i}`), "z file"];
	const native = { readdir: async () => names.map(name => ({ name, kind: "file" as const })) };
	const editor = installEditor({ ...workspace(), paths: path.posix, native });
	try {
		expect((await editor.suggest("@"))?.items).toEqual([{ label: "z file", value: '@"z file"' }]);
	} finally { editor.dispose(); }
});

it("SSH 断开时提示用户，不回退到宿主文件补全", async () => {
	await writeFile(path.join(tmp.path, "local-report.txt"), "local");
	const editor = installEditor({ ...workspace(), native: { async readdir() { throw new Error("SSH connection closed"); } } });
	try {
		expect(await editor.suggest("@local-report")).toBeNull();
		expect(editor.notify).toHaveBeenCalledWith(expect.stringContaining("SSH connection closed"), "error");
	} finally { editor.dispose(); }
});

it("粘贴文件随用户消息提交字节快照，不向模型提供宿主路径", async () => {
	const file = path.join(tmp.path, "example.txt");
	await writeFile(file, "selected content");
	const image = path.join(tmp.path, "example.gif");
	const gif = "R0lGODlhAQABAAAAACwAAAAAAQABAAA=";
	await writeFile(image, Buffer.from(gif, "base64"));
	vi.mocked(readClipboardFilePaths).mockResolvedValue([file, image]);
	const install = installEditor();
	try {
		const style = (s: string) => s;
		const editor = install.component?.(new TuiMainScreen(new ProcessTerminal()), { borderColor: style, selectList: { selectedPrefix: style, selectedText: style, description: style, scrollInfo: style, noMatch: style } }, KeybindingsManager.create(tmp.path));
		if (!(editor instanceof CustomEditor)) throw new Error("Missing SSH editor");
		editor.onPasteImage?.();
		await vi.waitFor(() => expect(editor.getText()).toMatch(/^\[attachment:/u));
		await writeFile(file, "new content");
		const result = install.input({ type: "input", text: editor.getText(), source: "interactive" });
		expect(result?.text).toContain('<file name="example.txt">\nselected content\n</file>');
		expect(result?.text).not.toContain(tmp.path);
		expect(result?.images).toEqual([{ type: "image", mimeType: "image/gif", data: gif }]);
	} finally { install.dispose(); }
});
