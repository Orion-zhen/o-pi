import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { GuiHost } from "../../../../src/gui/host/host.ts";
import { SessionManager } from "../../../../src/harness/session/manager.ts";
import { startModelServer } from "../../../cli/model-server.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";
import { dispatchCurrent } from "../current-session.ts";
import { readDialogs, readSnapshot } from "../read-snapshot.ts";

const temp = useTempDir("opi-pty-gui-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE", "PI_CACHE_RETENTION");

it.runIf(process.platform === "linux" && existsSync("/usr/bin/script"))("终端和 GUI 同样恢复旧分支，发出相同请求并交替续聊", async () => {
	setTestHome(temp.path);
	const cwd = path.join(temp.path, "work");
	const agent = path.join(temp.path, "agent");
	process.env.PI_CODING_AGENT_DIR = agent;
	process.env.PI_OFFLINE = "1";
	process.env.PI_CACHE_RETENTION = "long";
	await mkdir(path.join(cwd, ".pi"), { recursive: true });
	await writeFile(path.join(cwd, ".pi", "settings.json"), "{}");
	await mkdir(path.join(agent, "configs"), { recursive: true });
	await writeFile(path.join(cwd, "AGENTS.md"), "TRUSTED_PARITY_PROJECT");
	const fixture = await readFile(new URL("../../../fixtures/pi-migration/tree.jsonl", import.meta.url), "utf8");
	// 保留两条旧分支，让带工具调用的分支成为末尾叶子。
	const lines = fixture.replace('"/fixture/workspace"', JSON.stringify(cwd)).trimEnd().split("\n");
	const call = lines.findIndex(line => JSON.parse(line).id === "call");
	const other = lines.findIndex(line => JSON.parse(line).id === "other-model");
	const original = [...lines.slice(0, call), ...lines.slice(other), ...lines.slice(call, other)].join("\n") + "\n";
	const terminalFile = path.join(temp.path, "terminal.jsonl"), guiFile = path.join(temp.path, "gui.jsonl");
	for (const file of [terminalFile, guiFile]) await writeFile(file, original);
	for (const name of ["auto-title", "discord-presence"]) await writeFile(path.join(agent, "configs", name + ".jsonc"), '{"enabled":false}');
	const server = await startModelServer(() => ({ text: "PARITY_RESPONSE" }));
	const terminal = async (file: string, input: string) => {
		const run = promisify(execFile)("/usr/bin/script", ["-qfec",
			'stty cols 120 rows 40; exec bun "$ENTRY" --offline --session "$SESSION" "$INPUT"', "/dev/null"], {
			cwd, timeout: 12000, env: { ...process.env, TERM: "xterm-256color", OPI_NO_NOTIFICATIONS: "1",
				ENTRY: path.resolve("src/tui/main.ts"), SESSION: file, INPUT: input },
		});
		let buffer = "", trusted = false, done = false;
		run.child.stdout?.setEncoding("utf8").on("data", chunk => {
			buffer += chunk;
			if (!trusted && buffer.includes("仅本次信任")) {
				trusted = true;
				run.child.stdin?.write("\x1b[B\x1b[B\r");
			}
			if (!done && buffer.includes("PARITY_RESPONSE") && server.requests.at(-1)?.messages.some(m => JSON.stringify(m).includes(input))) {
				done = true;
				setTimeout(() => run.child.stdin?.write("\x04"), 150);
			}
		});
		await run;
		expect(trusted && done, buffer.slice(-1200)).toBe(true);
	};
	async function gui(file: string, text: string) {
		const host = new GuiHost();
		try {
			const client = host.createClient();
			const starting = host.start(cwd);
			await expect.poll(() => readDialogs(client)[0]?.title).toBe(`信任项目：${cwd}`);
			const dialog = readDialogs(client)[0];
			if (!dialog) throw new Error("缺少信任对话框");
			await dispatchCurrent(client, { action: "dialog", id: dialog.id, value: "仅本次信任" });
			await starting;
			await client.dispatch({ action: "openSession", path: file }, null);
			expect(readSnapshot(client)).toMatchObject({ sessionId: "old-session", model: { id: "patch" } });
			await dispatchCurrent(client, { action: "prompt", text, images: [], files: [], behavior: "followUp" });
		} finally { await host.dispose(); }
	}
	try {
		await writeFile(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
			api: "openai-completions", apiKey: "fixture", baseUrl: server.url, models: [{ id: "patch", reasoning: true }],
		} } }));
		await writeFile(path.join(agent, "settings.json"), JSON.stringify({ defaultProjectTrust: "ask", defaultTools: ["read"], compaction: { enabled: false } }));
		await terminal(terminalFile, "PARITY_FIRST");
		await gui(guiFile, "PARITY_FIRST");
		expect(server.requests).toHaveLength(2);
		expect(server.requests[0]?.model).toBe("patch");
		expect(server.requests[0]?.tools?.map(t => t.function.name)).toContain("codemode");
		expect(JSON.stringify(server.requests[0])).toContain("TRUSTED_PARITY_PROJECT");
		expect(server.requests[0]).toEqual(server.requests[1]);
		for (const file of [terminalFile, guiFile]) {
			const manager = SessionManager.open(file);
			const branch = manager.getBranch().map(e => e.id);
			expect(branch).toContain("restored");
			expect(branch).not.toContain("other-model");
			expect(manager.getEntries().some(e => e.id === "summary")).toBe(true);
			expect(manager.buildSessionProjection().thinkingLevel).toBe("high");
		}
		await gui(terminalFile, "GUI_CONTINUATION");
		expect(JSON.stringify(server.requests[2])).toContain("PARITY_RESPONSE");
		await terminal(terminalFile, "TUI_CONTINUATION");
		expect(JSON.stringify(server.requests[3])).toContain("GUI_CONTINUATION");
	} finally { await server.close(); }
}, 35000);
