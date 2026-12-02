import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { ProcessTerminal, stripTerminalSequences, TuiMainScreen, type Component } from "@earendil-works/pi-tui";
import { KeybindingsManager } from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js";
import { plainTheme } from "../../src/gui/host/session/theme.ts";

// 只挂载组件，不启动终端或监听标准输入。
export function dialogUi(open: (dialog: Component) => void, terminal = new ProcessTerminal()): Pick<ExtensionUIContext, "custom"> {
	const tui = new TuiMainScreen(terminal);
	tui.requestRender = () => {};
	return { custom: (factory) => new Promise((done, reject) => {
		Promise.resolve(factory(tui, plainTheme, new KeybindingsManager(), done)).then(open).catch(reject);
	}) };
}

export async function renderReport(width: number, show: (ui: Pick<ExtensionUIContext, "custom">) => Promise<void>): Promise<string[]> {
	const terminal = new class extends ProcessTerminal { override get rows() { return 200; } }();
	let lines: string[] = [];
	await show(dialogUi(viewer => {
		lines = viewer.render(width).map(stripTerminalSequences);
		viewer.handleInput?.("q");
	}, terminal));
	return lines;
}
