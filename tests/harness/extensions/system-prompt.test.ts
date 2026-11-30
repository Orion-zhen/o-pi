import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import { beforeEach, describe, expect, it } from "vitest";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";

import { localPrompt } from "../../../src/harness/system-prompt/service.ts";
import { buildSystemPrompt, normalizeBuildSystemPromptOptions } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/system-prompt.js";
import { createTuiExtensions } from "../../../src/tui/extensions.ts";
import { registerExtension } from "../../helpers/extension.ts";

preserveEnv("PI_SUBAGENT_CHILD", "PI_SUBAGENT_FORK", "PI_SUBAGENT_FORK_SYSTEM_PROMPT_FILE", "PI_CODING_AGENT_DIR", "HOME", "USERPROFILE");
const temp = useTempDir("o-pi-fork-system-prompt-");

beforeEach(async () => {
	const agentDir = temp.path;
	process.env.PI_CODING_AGENT_DIR = path.join(agentDir, "agent");
	setTestHome(agentDir);
	await mkdir(path.join(agentDir, "agent", "agents"), { recursive: true });
});

async function build(options: BuildSystemPromptOptions) {
	const normalized = normalizeBuildSystemPromptOptions(options);
	await localPrompt.prepare(normalized, { cwd: options.cwd, isProjectTrusted: () => true });
	return buildSystemPrompt(normalized);
}

describe("system prompt extension", () => {
	it("子代理提示词采用 Agent Markdown 正文，不包含 frontmatter", async () => {
		process.env.PI_SUBAGENT_CHILD = "1";
		const prompt = await build({ cwd: "/repo", customPrompt: "---\nname: scout\ndescription: Scout agent\n---\nInspect the workspace." });
		expect(prompt).toContain("Inspect the workspace.");
		expect(prompt).not.toContain("description: Scout agent");
	});

	it("fork 子进程逐字读取父 system prompt 且不要求 Agent Markdown", async () => {
		const prompt = "Exact parent prompt.\n保留 Unicode 与换行。\n";
		const promptPath = path.join(temp.path, "prompt.txt");
		await writeFile(promptPath, prompt);
		process.env.PI_SUBAGENT_CHILD = "1";
		process.env.PI_SUBAGENT_FORK = "1";
		process.env.PI_SUBAGENT_FORK_SYSTEM_PROMPT_FILE = promptPath;

		await expect(build({ cwd: "/different" })).resolves.toBe(prompt);
	});

	it("子进程缺少 Agent Markdown 时拒绝启动", async () => {
		process.env.PI_SUBAGENT_CHILD = "1";
		await expect(build({ cwd: "/repo" })).rejects.toThrow();
	});

	it("/system 展示当前工作区提示词，不写入消息或编辑器", async () => {
		const extension = createTuiExtensions({}).find(({ name }) => name === "system-prompt");
		if (!extension || typeof extension === "function") throw new Error("Missing named system-prompt extension");
		const command = registerExtension(extension.factory).commands.get("system");
		if (!command) throw new Error("Missing /system command");
		let customCalled = false;
		let writeCalled = false;

		await command("", {
			mode: "tui", cwd: "/repo",
			hasUI: true,
			getSystemPromptOptions: () => ({ cwd: "/repo", selectedTools: ["read"] }),
			isIdle: () => true,
			isProjectTrusted: () => true,
			sessionManager: { buildSessionProjection: () => ({ messages: [] }) },
			ui: {
				select: async () => undefined,
				editor: async () => {
					writeCalled = true;
					return undefined;
				},
				setEditorText: () => {
					writeCalled = true;
				},
				custom: async (factory: (tui: never, theme: never, keybindings: never, done: (result: void) => void) => unknown) => {
					customCalled = true;
					const viewer = factory(
						{ terminal: { rows: 30 } } as never,
						{ fg: (_color: string, text: string) => text, bold: (text: string) => text } as never,
						{} as never,
						() => undefined,
					) as { render(width: number): string[]; handleInput(data: string): void };
					expect(viewer.render(80).join("\n")).toContain("Workspace: /repo");
					viewer.handleInput("q");
					return undefined;
				},
			},
			sendMessage: () => {
				writeCalled = true;
			},
		});

		expect(customCalled).toBe(true);
		expect(writeCalled).toBe(false);
	});
});
