import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { expect, it, onTestFinished, vi } from "vitest";
import { skillStatusCommand } from "../../../../src/harness/context/skills/commands.ts";
import { PRUNE_STATE } from "../../../../src/harness/context/prune/state.ts";
import { assistant, pruneState, toolResult } from "../prune/fixtures.ts";
import { workspaceTools } from "../../../helpers/workspace-tools.ts";
import { localSession } from "../../../../src/harness/runtime/workspace-bindings/local.ts";
import { openTestSession } from "../../../helpers/session.ts";
import { useTempDir, useTestConfigs } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-skill-command-");
useTestConfigs();
const header = '<invoked_skill root="skill://demo"/>';

async function start(disabled = false) {
	const folder = path.join(temp.path, ".pi", "skills", "demo");
	await mkdir(folder, { recursive: true });
	const write = (body: string, manualOnly = false) => writeFile(path.join(folder, "SKILL.md"),
		`---\nname: demo\ndescription: Demo skill\ndisable-model-invocation: ${manualOnly}\n---\n${body}`);
	await write("first version", disabled);
	const sessionManager = SessionManager.inMemory(temp.path);
	const runtime = await openTestSession(sessionManager);
	onTestFinished(() => runtime.dispose());
	const notify = vi.spyOn(runtime.session.bindings, "notify").mockImplementation(() => {});
	const sendMessage = vi.spyOn(runtime.session, "sendCustomMessage");
	const ctx = { isProjectTrusted: () => true, cwd: temp.path, sessionManager, ui: { notify } };
	const tools = workspaceTools(localSession(), temp.path, sessionManager, path.join(folder, "SKILL.md"), "project");
	const tool = tools.registered.find(t => t.name === "skill");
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
		input: async (text: string) => (await runtime.session.input.preparePrompt(text))?.text,
		status: () => skillStatusCommand.handler("", ctx),
	};

}

it("手动加载模型不可用的技能并更新 /skill；只有加载成功才继续任务", async () => {
	const { agent, input, status, notify, sendMessage, write } = await start(true);
	await status();
	expect(notify).toHaveBeenLastCalledWith("Disclosed skills:\n  none", "info");
	expect(await input("/skill:missing 检查代码")).toBeUndefined();
	expect(notify).toHaveBeenLastCalledWith('skill "missing" was not found.', "error");
	expect(sendMessage).not.toHaveBeenCalled();
	await write("updated");
	expect((await agent()).details).toMatchObject({ error: { code: "SKILL_NOT_LOADABLE" } });
	expect(await input("/skill:demo")).toBeUndefined();
	expect(sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ content: `${header}\n\nupdated` }), { triggerTurn: false });
	expect(await input("/skill:demo 检查代码")).toBe("检查代码");
	expect(sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ content: header }), { triggerTurn: false });
	await status();
	expect(notify).toHaveBeenLastCalledWith("Disclosed skills:\n  demo · project · manual", "info");
});

it("手动技能只解析一次，任务中提到的技能命令保留原文", async () => {
	const { input, sendMessage } = await start();
	expect(await input("/skill:demo /skill:demo 如何使用")).toBe("/skill:demo 如何使用");
	expect(sendMessage).toHaveBeenCalledTimes(1);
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
