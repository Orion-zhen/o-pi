import { copyFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { getCurrentTools } from "@earendil-works/pi-ai";
import { beforeEach, expect, it } from "vitest";
import { readSessionIndex } from "../../../../src/gui/host/catalog/session-index.ts";
import { GuiHistory } from "../../../../src/gui/host/projection/history.ts";
import { GuiPayloads } from "../../../../src/gui/host/projection/payloads.ts";
import { createWorkspaceManager, openHistoryManager } from "../../../../src/gui/host/workspace/location.ts";
import { applyPersistedToolPruning } from "../../../../src/harness/prune/prune.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-session-baseline-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR");
const samples = new URL("../../../fixtures/pi-migration/", import.meta.url);
const cwd = "/fixture/workspace";
let file: string;
let empty: string;
beforeEach(async () => {
	setTestHome(temp.path);
	process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	const dir = path.join(process.env.PI_CODING_AGENT_DIR, "sessions", "--fixture-workspace--");
	await mkdir(dir, { recursive: true });
	file = path.join(dir, "tree.jsonl");
	empty = path.join(dir, "new.jsonl");
	await copyFile(new URL("tree.jsonl", samples), file);
	await copyFile(new URL("new.jsonl", samples), empty);
});

it("目录列出指定工作区的空会话和历史树，不依赖当前分支正文", async () => {
	const { sessions } = await readSessionIndex([cwd]);
	expect(sessions.map(s => [s.path, s.title])).toEqual(expect.arrayContaining([[file, "Baseline branches"], [empty, "(no messages)"]]));
	expect(sessions).toHaveLength(2);
});

it.each(["v1", "v2"])("旧格式 %s 从样本副本读取 GUI 与模型正文", async version => {
	const name = `legacy-${version}.jsonl`;
	const copy = path.join(path.dirname(file), name);
	await copyFile(new URL(name, samples), copy);
	const manager = openHistoryManager(copy);
	const expected = version === "v1" ? [{ role: "user", content: "V1_QUESTION" }]
		: [{ role: "user", content: "V2_QUESTION" }, { role: "custom", content: "V2_NOTICE" }];
	const history = new GuiHistory(new GuiPayloads()).project(manager);
	expect(history.entries.flatMap(entry => entry.messages)).toMatchObject(expected);
	expect(manager.buildSessionContext().messages).toMatchObject(expected);
	if (version === "v2") expect(manager.getLeafId()).toBe("hook");
});

const alpha = { role: "system", content: "SYSTEM_ALPHA" };
const raw = { role: "user", content: "RAW_QUESTION" };
const edited = { role: "user", content: "EDITED_QUESTION" };
const call = { role: "assistant", content: [{ type: "toolCall", id: "code", name: "codemode" }] };
const result = { role: "toolResult", toolCallId: "code", content: [{ type: "text", text: "SCRIPT_OUTPUT" }] };
const kept = { role: "user", content: "KEPT_QUESTION" };
const notice = { role: "custom", content: "CUSTOM_NOTICE" };
const callHistory = ["system", "question", "call", "result"];
const leaves = [
	{ leaf: "pruned", modelId: "patch", level: "high", tools: ["codemode"], gui: callHistory, messages: [alpha, raw] },
	{ leaf: "edited", modelId: "patch", level: "high", tools: ["codemode"], gui: callHistory, messages: [alpha, edited] },
	{ leaf: "restored", modelId: "patch", level: "high", tools: ["codemode"], gui: callHistory, messages: [alpha, edited, call, result] },
	{ leaf: "notice", modelId: "flat", level: "off", tools: [], gui: ["system", "question", "other-system", "kept", "notice"],
		messages: [alpha, raw, { role: "system", content: "SYSTEM_BETA" }, kept, notice] },
	{ leaf: "summary", modelId: "flat", level: "off", tools: [], gui: ["summary", "kept", "notice"],
		messages: [{ role: "system", content: "SYSTEM_ALPHA\n\nSYSTEM_BETA" }, { role: "compactionSummary", summary: "EARLIER_WORK" }, kept, notice] },
];

it.each(leaves)("$leaf: 区分 GUI 原文、当前分支和下一轮模型上下文", async ({ leaf, gui, messages, modelId, level, tools }) => {
	const manager = openHistoryManager(file);
	manager.branch(leaf);
	const { entries, contextEntryIds } = new GuiHistory(new GuiPayloads()).project(manager);
	const visible = new Set(entries.filter(entry => entry.messages.length).map(entry => entry.id));
	expect(contextEntryIds.filter(id => visible.has(id))).toEqual(gui);
	expect(entries.find(entry => entry.id === "question")?.messages).toMatchObject([raw]);
	expect(entries.find(entry => entry.id === "result")?.messages).toMatchObject([{ nestedCalls: { calls: [
		{ id: "code/1", output: { preview: { details: { diff: "+ GUI_ONLY_DIFF" } } } },
	] } }]);
	const ctx = manager.buildSessionContext();
	const next = applyPersistedToolPruning(ctx.messages, manager.getBranch());
	expect(next).toMatchObject(messages);
	expect(JSON.stringify(next)).not.toContain("GUI_ONLY_DIFF");
	expect(getCurrentTools(next.filter(m => m.role === "system")).map(t => t.name)).toEqual(tools);
	expect(ctx.model).toEqual({ provider: "fixture", modelId });
	expect(ctx.thinkingLevel).toBe(level);
	expect(await readFile(file)).toEqual(await readFile(new URL("tree.jsonl", samples)));
});

it("空会话、新建会话与旧分支都能原地追加并重新打开", async () => {
	const workspace = path.join(temp.path, "workspace");
	await mkdir(workspace);
	const fresh = createWorkspaceManager({ cwd: workspace, sdkCwd: workspace });
	for (const manager of [fresh, openHistoryManager(empty), openHistoryManager(file)]) {
		const target = manager.getSessionFile();
		if (!target) throw new Error("缺少会话文件");
		if (target === file) manager.branch("edited");
		else expect(manager.buildSessionContext().messages).toEqual([]);
		const parent = target === file ? "edited" : null;
		const prefix = manager === fresh ? "" : await readFile(target, "utf8");
		const question = { role: "user" as const, content: "CONTINUE", timestamp: 8 };
		const id = manager.appendMessage(question);
		const reopened = openHistoryManager(target);
		expect(reopened.getHeader()).toMatchObject({ version: 3, id: manager.getSessionId() });
		expect(reopened.getLeafId()).toBe(id);
		expect(reopened.getLeafEntry()).toMatchObject({ parentId: parent, message: question });
		const next = applyPersistedToolPruning(reopened.buildSessionContext().messages, reopened.getBranch());
		expect(next).toMatchObject(target === file ? [alpha, edited, question] : [question]);
		expect((await readFile(target, "utf8")).startsWith(prefix)).toBe(true);
	}
});
