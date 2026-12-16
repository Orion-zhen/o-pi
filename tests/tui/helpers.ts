import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProcessTerminal, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { AppHost } from "../../src/host/app-host.ts";
import { Workbench } from "../../src/tui/workbench/workbench.ts";
import { configureModel } from "../helpers/model-fixture.ts";
import { preserveEnv, setTestHome, useTempDir } from "../helpers/lifecycle.ts";
import { startModelServer, type ModelResponse } from "../helpers/model-server.ts";

class TestTerminal extends ProcessTerminal {
	private width = 128;
	private height = 32;
	readonly writes: string[] = [];
	input: (data: string) => void = () => {};
	private onResize: () => void = () => {};

	override get columns() { return this.width; }
	override get rows() { return this.height; }
	override start(input: (data: string) => void, resize: () => void) {
		this.input = input;
		this.onResize = resize;
	}
	override stop() {}
	override write(data: string) { this.writes.push(data); }
	override hideCursor() {}
	override showCursor() {}

	resize(width: number, height = this.height) {
		this.width = width;
		this.height = height;
		this.onResize();
	}

	type(text: string) { for (const char of text) this.input(char); }
}

const temp = useTempDir("opi-tui-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");
export let cwd: string, agentDir: string;
export let host: AppHost, terminal: TestTerminal, ui: Workbench;
export const quit = vi.fn();
export const reply = vi.fn<() => ModelResponse | Promise<ModelResponse>>();
export let model: Awaited<ReturnType<typeof startModelServer>>;

beforeEach(async () => {
	setTestHome(temp.path);
	cwd = join(temp.path, "project");
	agentDir = join(temp.path, "agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.PI_OFFLINE = "1";
	await mkdir(cwd);
	quit.mockClear();
	reply.mockReset().mockReturnValue({ text: "已收到问题" });
	model = await startModelServer(reply);
	await configureModel(agentDir, model.url, "tui-fixture", { images: true });
	await writeFile(join(agentDir, "configs", "discord-presence.jsonc"), '{"enabled":false}');
	await writeFile(join(agentDir, "configs", "auto-title.jsonc"), '{"enabled":false}');
	host = new AppHost();
	terminal = new TestTerminal();
	ui = new Workbench(terminal, host.createClient(), quit);
});

export async function start() {
	ui.start();
	await host.start(cwd);
	await expect.poll(() => screen()[0], { timeout: 5000 }).toContain("就绪");
}

afterEach(async () => {
	ui.stop({ preserveScreen: true });
	try { await host.dispose(); }
	finally { await model.close(); }
});

export const screen = () => ui.getScreenLines().map(stripTerminalSequences);
export const shown = (text: string) => expect.poll(() => screen().join("\n"), { timeout: 5000 }).toContain(text);

// 以终端格定位，经过 pi-tui 的 SGR 解码和实际命中测试。
export async function click(text: string) {
	await shown(text);
	const rows = screen();
	const y = rows.findIndex(row => row.includes(text));
	const row = rows[y];
	if (!row) throw new Error(`未找到 ${text}`);
	const x = visibleWidth(row.slice(0, row.indexOf(text)));
	const mouse = `\x1b[<0;${x + 1};${y + 1}`;
	terminal.input(mouse + "M");
	terminal.input(mouse + "m");
}
