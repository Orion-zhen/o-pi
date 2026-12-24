import { contentText } from "@earendil-works/pi-ai";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { expect, it, onTestFinished, vi } from "vitest";
import { skillStatusCommand } from "../../../../src/harness/context/skills/commands.ts";
import { assistant } from "../prune/fixtures.ts";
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
	const sessionManager = SessionManager.create(temp.path);
	const { session, dispose } = await openTestSession(sessionManager);
	onTestFinished(dispose);
	const notify = vi.fn();
	const disclosures = () => sessionManager.getBranch().filter(e => e.type === "custom_message").map(e => e.content);
	const tool = session.tools.catalog.get("skill");
	if (!tool) throw new Error("Missing skill tool");
	let calls = 0;
	const agent = async (name = "demo") => {
		const id = `skill-${++calls}`;
		sessionManager.appendMessage(assistant([{ type: "toolCall", id, name: "skill", arguments: { name } }]));
		const result = await tool.execute(id, { name });
		sessionManager.appendMessage({ ...result, role: "toolResult", toolCallId: id, toolName: "skill", timestamp: Date.now(), isError: result.isError === true });
		return { ...result, text: contentText(result.content) };
	};
	return { agent, write, notify, disclosures,
		manual: () => session.prompt({ kind: "skill", name: "demo", task: "" }, "followUp"),
		status: () => skillStatusCommand.handler("", { sessionManager, ui: { notify } }),
	};
}

it("手动加载模型不可用的技能并更新 /skill", async () => {
	const { agent, manual, status, notify, disclosures } = await start(true);
	await status();
	expect(notify).toHaveBeenLastCalledWith("Disclosed skills:\n  none", "info");
	expect((await agent()).details).toMatchObject({ error: { code: "SKILL_NOT_LOADABLE" } });
	await manual();
	expect(disclosures().at(-1)).toBe(`${header}\n\nfirst version`);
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

it("模型和手动加载只披露一次正文，文件版本变化后重新披露", async () => {
	const { agent, manual, disclosures, write } = await start();
	expect((await agent()).text).toBe(`${header}\n\nfirst version`);
	await manual();
	expect(disclosures().at(-1)).toBe(header);
	expect((await agent()).text).toBe(header);
	await write("second version");
	expect((await agent()).text).toBe(`${header}\n\nsecond version`);
	await write("first version");
	expect((await agent()).text).toBe(`${header}\n\nfirst version`);
});
