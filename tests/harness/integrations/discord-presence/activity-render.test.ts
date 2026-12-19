import { expect, it } from "vitest";
import { classifyTool } from "../../../../src/harness/integrations/discord-presence/activity/classify.ts";
import { PresenceActivityTracker } from "../../../../src/harness/integrations/discord-presence/activity/tracker.ts";
import { renderDiscordActivity } from "../../../../src/harness/integrations/discord-presence/activity/render.ts";
import { loadDiscordPresenceConfig } from "../../../../src/harness/integrations/discord-presence/config.ts";
import { useTestConfigs } from "../../../helpers/lifecycle.ts";
import { writeFile } from "node:fs/promises";

const configFile = useTestConfigs();

it.each([
	["read", { path: "/repo/src/main.ts" }, { kind: "reading", file: "main.ts", language: "TypeScript" }],
	["edit", { path: "README.md" }, { kind: "editing", file: "README.md", language: "Markdown" }],
	["write", { path: "main.rs" }, { kind: "writing", file: "main.rs", language: "Rust" }],
	["grep", { query: "private query" }, { kind: "searching", tool: "grep" }],
	["websearch", { query: "private query" }, { kind: "browsing", tool: "websearch" }],
	["skill", { name: "development" }, { kind: "other_tool", tool: "skill" }],
] as const)("展示 %s 的活动，不发布完整路径或查询内容", (tool, args, expected) => {
	const activity = classifyTool(tool, args);
	expect(activity).toMatchObject(expected);
	expect(JSON.stringify(activity)).not.toMatch(/private query|\/repo\//u);
});

it("并行执行时展示最新工具，依次结束后回到思考和空闲", () => {
	const tracker = new PresenceActivityTracker();
	tracker.startTurn();
	tracker.startTool("a", "read", { path: "a.ts" });
	tracker.startTool("b", "bash", { command: "npm test" });
	expect(tracker.current()).toMatchObject({ kind: "shell", executable: "npm" });
	tracker.endTool("b");
	expect(tracker.current()).toMatchObject({ kind: "reading", file: "a.ts" });
	tracker.endTool("a");
	expect(tracker.current().kind).toBe("thinking");
	tracker.clear();
	expect(tracker.current().kind).toBe("idle");
});

it("流式写文件只在顶层 path 闭合后展示文件名，不把正文里的路径当成目标", () => {
	const tracker = new PresenceActivityTracker();
	const stream = { messageKey: "1", contentIndex: 0 };
	const call = { id: "write-1", name: "write", arguments: {} };
	const args = { content: '{"path":"example.ts"}', path: "src/index.ts" };
	tracker.stream({ ...stream, phase: "start", call });
	const prefix = JSON.stringify(args).slice(0, -3);
	tracker.stream({ ...stream, phase: "delta", delta: prefix, call: { ...call, arguments: { ...args, path: "src/index.t" } } });
	expect(tracker.current()).not.toHaveProperty("file");
	const completed = { ...call, arguments: args };
	tracker.stream({ ...stream, phase: "delta", delta: JSON.stringify(args).slice(prefix.length), call: completed });
	expect(tracker.current()).toMatchObject({ file: "index.ts", language: "TypeScript" });
	tracker.stream({ ...stream, phase: "end", call: completed });
	tracker.startTool(call.id, call.name, args);
	expect(tracker.current().file).toBe("index.ts");
});

it("消息中止后不再展示未执行的流式工具", () => {
	const tracker = new PresenceActivityTracker();
	tracker.stream({ messageKey: "1", contentIndex: 0, phase: "start", call: { id: "a", name: "edit", arguments: {} } });
	expect(tracker.current().kind).toBe("editing");
	tracker.abortMessage("1");
	expect(tracker.current().kind).toBe("thinking");
});

it.each([
	["bash", "TOKEN=private /usr/bin/gi", "TOKEN=private /usr/bin/git status", "git"],
	["powershell", String.raw`& 'C:\private dir\git`, String.raw`& 'C:\private dir\git.exe' status`, "git.exe"],
	["powershell", "$env:BUILD='private'; np", "$env:BUILD='private'; npm test", "npm"],
	["powershell", "& $env:P", "& $env:PRIVATE_TOOL --version", undefined],
] as const)("%s 流式生成和执行均只发布稳定程序名：%s", async (name, partial, command, executable) => {
	const tracker = new PresenceActivityTracker();
	const stream = { messageKey: "1", contentIndex: 0 }, call = { id: "shell-1", name, arguments: { command } };
	tracker.stream({ ...stream, phase: "start", call: { ...call, arguments: {} } });
	const prefix = JSON.stringify({ command: partial }).slice(0, -2);
	tracker.stream({ ...stream, phase: "delta", delta: prefix, call: { ...call, arguments: { command: partial } } });
	expect(tracker.current().executable).toBeUndefined();
	tracker.stream({ ...stream, phase: "delta", delta: JSON.stringify(call.arguments).slice(prefix.length), call });
	expect(tracker.current().executable).toBe(executable);
	tracker.stream({ ...stream, phase: "end", call });
	tracker.startTool(call.id, name, call.arguments);
	const config = await loadDiscordPresenceConfig(undefined);
	const payload = renderDiscordActivity(config, config.profile.config, tracker.current(), { model: "model", project: "repo", session: "test", startedAt: 1 });
	expect(payload?.details).toBe(`Running ${executable ?? "command"}`);
	expect(JSON.stringify(payload)).not.toMatch(/private/iu);
});

it("按档位、模板和图片配置展示活动，文本遵守 Discord 长度限制", async () => {
	await writeFile(configFile("discord-presence"), JSON.stringify({
		profile: "detailed", profiles: { detailed: { state: "{project} · {model}" } },
		assets: { large: { key: "pi_logo", text: "Pi\nCoding Agent" }, small: { languages: { shell: "script" } } },
	}));
	const config = await loadDiscordPresenceConfig(undefined);
	const session = { project: "o-pi", model: "GPT", session: "Presence", startedAt: 123 };
	const editing = classifyTool("edit", { path: String.raw`C:\private\Export.psm1` });
	const detailed = config.profile.config;
	expect(renderDiscordActivity(config, detailed, editing, session)).toEqual({
		details: "Editing Export.psm1", state: "o-pi · GPT", startTimestamp: 123, instance: false,
		largeImageKey: "pi_logo", largeImageText: "Pi Coding Agent", smallImageKey: "script", smallImageText: "PowerShell",
	});
	expect(renderDiscordActivity(config, detailed, editing, { ...session, model: "x".repeat(140) })?.state).toHaveLength(128);
});
