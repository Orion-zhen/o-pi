import { writeFile } from "node:fs/promises";
import path from "node:path";
import { loadSkillsFromDir, SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import skillContextExtension from "../../../src/harness/extensions/skill-context.ts";
import { PRUNE_STATE } from "../../../src/harness/prune/prune.ts";
import { assistant, pruneState, toolResult } from "../prune/fixtures.ts";
import { registerExtension } from "../../helpers/extension.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-skill-command-");
const header = '<invoked_skill root="skill://demo"/>';

async function start(disabled = false) {
	const write = (body: string, manualOnly = false) => writeFile(path.join(temp.path, "SKILL.md"),
		`---\nname: demo\ndescription: Demo skill\ndisable-model-invocation: ${manualOnly}\n---\n${body}`);
	await write("first version", disabled);
	const { skills } = loadSkillsFromDir({ dir: temp.path, source: "project" });
	const sessionManager = SessionManager.inMemory(temp.path);
	const notify = vi.fn(), sendMessage = vi.fn();
	const ctx = { cwd: temp.path, sessionManager, ui: { notify } };
	const { handlers, commands, registered } = registerExtension(skillContextExtension, {
		getCommands: () => skills.map(({ name, sourceInfo }) => ({ name: `skill:${name}`, source: "skill", sourceInfo })),
		appendEntry: sessionManager.appendCustomEntry.bind(sessionManager), sendMessage,
	});
	await handlers.get("before_agent_start")?.({ systemPromptOptions: { skills } }, ctx);
	const tool = registered.find(t => t.name === "skill");
	if (!tool) throw new Error("Missing skill tool");
	let calls = 0;
	const agent = async (name = "demo") => {
		const id = `skill-${++calls}`;
		sessionManager.appendMessage(assistant([{ type: "toolCall", id, name: "skill", arguments: { name } }]));
		const result = await tool.execute(id, { name }, undefined, undefined, ctx);
		sessionManager.appendMessage({ ...toolResult(id, result.content[0]?.text ?? ""), toolName: "skill", isError: result.isError === true });
		return result;
	};
	return { agent, write, notify, sendMessage, sessionManager,
		input: (text: string) => handlers.get("input")?.({ type: "input", text, source: "interactive" }, ctx),
		status: () => commands.get("skill")?.("", ctx),
	};
}

it("手动加载模型不可用的技能并更新 /skill；只有加载成功才继续任务", async () => {
	const { agent, input, status, notify, sendMessage, write } = await start(true);
	await status();
	expect(notify).toHaveBeenLastCalledWith("Disclosed skills:\n  none", "info");
	expect(await input("/skill:missing 检查代码")).toEqual({ action: "handled" });
	expect(notify).toHaveBeenLastCalledWith('skill "missing" was not found.', "error");
	expect(sendMessage).not.toHaveBeenCalled();
	await write("updated");
	expect((await agent()).details).toMatchObject({ error: { code: "SKILL_NOT_LOADABLE" } });
	expect(await input("/skill:demo")).toEqual({ action: "handled" });
	expect(sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ content: `${header}\n\nupdated` }), { triggerTurn: false });
	expect(await input("/skill:demo 检查代码")).toEqual({ action: "transform", text: "检查代码" });
	expect(sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ content: header }), { triggerTurn: false });
	await status();
	expect(notify).toHaveBeenLastCalledWith("Disclosed skills:\n  demo · project · manual", "info");
});

it("模型不能加载已改为仅手动的原件，也不能把资源地址当技能名", async () => {
	const { agent, write, status, notify } = await start();
	await write("manual only", true);
	expect(await agent()).toMatchObject({ isError: true, details: { error: { code: "SKILL_NOT_LOADABLE" } } });
	expect(await agent("skill://demo/checklist.md")).toMatchObject({ isError: true, details: { error: { code: "SKILL_PATH_USE_FILESYSTEM" } } });
	await status();
	expect(notify).toHaveBeenLastCalledWith("Disclosed skills:\n  none", "info");
});

it("跨入口只披露一次正文；prune 移除工具结果或文件版本变化后重新披露", async () => {
	const { agent, input, sendMessage, sessionManager, write } = await start();
	expect((await agent()).content[0]?.text).toBe(`${header}\n\nfirst version`);
	await input("/skill:demo");
	expect(sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ content: header }), { triggerTurn: false });
	sessionManager.appendCustomEntry(PRUNE_STATE, pruneState(["skill-1"]));
	await input("/skill:demo");
	expect(sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ content: `${header}\n\nfirst version` }), { triggerTurn: false });
	expect((await agent()).content[0]?.text).toBe(header);
	await write("second version");
	expect((await agent()).content[0]?.text).toBe(`${header}\n\nsecond version`);
	await write("first version");
	expect((await agent()).content[0]?.text).toBe(`${header}\n\nfirst version`);
});
