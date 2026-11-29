import { writeFile } from "node:fs/promises";
import path from "node:path";
import { KeybindingsManager } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js";
import { CustomEditor, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { CombinedAutocompleteProvider, ProcessTerminal, TuiMainScreen } from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";
import { useTempDir } from "../../helpers/lifecycle.ts";
import { NodeNativeFileSystem } from "../../../src/harness/filesystem/platform/node/native-filesystem.ts";
import { installSshInput } from "../../../src/tui/editor/ssh-input.ts";
import { sshPathCompletion } from "../../../src/tui/editor/ssh-paths.ts";
import { readClipboardFilePaths } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/clipboard.js";

vi.mock("../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/clipboard.js", () => ({ readClipboardFilePaths: vi.fn(), readClipboardText: vi.fn() }));
const tmp = useTempDir("opi-ssh-input-");
const workspace = () => ({ paths: path.posix, root: tmp.path, homeDirectory: tmp.path, native: new NodeNativeFileSystem() });

it("路径补全查工作区，命令名仍由 SDK 补全", async () => {
	await writeFile(path.join(tmp.path, "remote marker"), "remote");
	const provider = sshPathCompletion(new CombinedAutocompleteProvider([{ name: "tools", description: "tools" }], "/"), workspace());
	const query = (s: string) => provider.getSuggestions([s], 0, s.length, { signal: new AbortController().signal });
	expect((await query("read @rem"))?.items).toEqual([{ value: '@"remote marker"', label: "remote marker" }]);
	expect(await query("read @missing/nope")).toBeNull();
	expect((await query("/too"))?.items[0]?.value).toBe("tools");
});

it("双引号文件名不占用 TUI 可插入的补全名额", async () => {
	const names = [...Array.from({ length: 40 }, (_, i) => `a"${i}`), "z file"];
	const native = { readdir: async () => names.map(name => ({ name, kind: "file" as const })) };
	const provider = sshPathCompletion(new CombinedAutocompleteProvider([], "/"), { paths: path.posix, root: "/repo", homeDirectory: "/home", native });
	const result = await provider.getSuggestions(["@"], 0, 1, { signal: new AbortController().signal });
	expect(result?.items).toEqual([{ label: "z file", value: '@"z file"' }]);
});

it("粘贴文件随用户消息提交字节快照，不向模型提供宿主路径", async () => {
	const file = path.join(tmp.path, "example.txt");
	await writeFile(file, "selected content");
	const image = path.join(tmp.path, "example.gif");
	const gif = "R0lGODlhAQABAAAAACwAAAAAAQABAAA=";
	await writeFile(image, Buffer.from(gif, "base64"));
	vi.mocked(readClipboardFilePaths).mockResolvedValue([file, image]);
	type Factory = NonNullable<ReturnType<ExtensionUIContext["getEditorComponent"]>>;
	let factory: Factory | undefined;
	const install = installSshInput({ getEditorComponent: () => factory, setEditorComponent: f => { factory = f; }, addAutocompleteProvider() {}, notify: vi.fn() }, workspace());
	try {
		const style = (s: string) => s;
		const editor = factory?.(new TuiMainScreen(new ProcessTerminal()), { borderColor: style, selectList: { selectedPrefix: style, selectedText: style, description: style, scrollInfo: style, noMatch: style } }, KeybindingsManager.create(tmp.path));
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
