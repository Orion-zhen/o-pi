import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { beforeAll, expect, it } from "vitest";
import { initTheme, theme } from "../../src/tui/theme/theme.ts";
import { keyHint, keyText } from "../../src/tui/components/keybinding-hints.ts";
import { toolRenderer } from "../../src/tui/chat/tool-renderers.ts";
import { renderSkillMessage } from "../../src/tui/chat/skill-context/renderer.ts";
import { SKILL_CONTEXT_MESSAGE } from "../../src/harness/skill-context/types.ts";

beforeAll(() => initTheme("dark", false));

const toolNames = ["ls", "find", "grep", "read", "write", "edit", "bash", ...(process.platform === "win32" ? ["powershell"] : []), "websearch", "webfetch", "skill", "subagent"];

it("每种工作区工具都可以在终端渲染", () => {
	for (const name of toolNames) {
		const renderers = toolRenderer(name, true);
		if (name !== "write") expect(renderers?.renderCall, name).toBeTypeOf("function");
		if (name !== "bash" && name !== "powershell") expect(renderers?.renderResult, name).toBeTypeOf("function");
	}
	expect(toolRenderer("edit", true)?.renderShell).toBe("self");
});

it("手动技能回放只为完整记录渲染卡片，其余回退到正文", async () => {
	const message = { role: "custom" as const, customType: SKILL_CONTEXT_MESSAGE, display: true, timestamp: 1, content: "saved skill body" };
	const render = (details: unknown) => renderSkillMessage({ ...message, details }, false, theme)?.render(120).map(stripTerminalSequences).join("\n") ?? message.content;
	expect(render(undefined)).toContain(message.content);
	expect(render({ deduplicated: false })).toContain(message.content);
	const card = render({ name: "review", root: "skill://review", contentHash: "hash", scope: "user", loadedBy: "manual", deduplicated: false, chars: 15 });
	expect(card).toContain("review");
	expect(card).not.toContain(message.content);
});

it("两种 shell 使用各自的命令前缀，保留原生结果渲染和其他工具的呈现器", async () => {
	for (const [name, prompt] of [["bash", "$"], ["powershell", "PS>"]] as const) {
		const renderer = toolRenderer(name, true);
		const args = { command: "git status" };
		const call = renderer?.renderCall?.(args, theme, {
			toolCallId: name, args, cwd: process.cwd(), state: {}, lastComponent: undefined, keyText, keyHint,
			invalidate() {}, argsComplete: true, executionStarted: true, expanded: false, isPartial: false,
			showImages: false, isError: false, durationMs: undefined, outputPad: 1,
		});
		expect(call?.render(80).map((line) => stripTerminalSequences(line).trimEnd())).toEqual([`${prompt} ${args.command}`]);
		expect(renderer?.renderResult).toBeTypeOf("function");
	}
	expect(toolRenderer("external", true)).toBeUndefined();
});
