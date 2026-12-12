import { serializeSessionBranch } from "../../../../src/harness/session/history/export.ts";
import { importSession } from "../../../../src/harness/runtime/navigation.ts";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { getCurrentTools } from "@earendil-works/pi-ai";
import { beforeEach, expect, it } from "vitest";
import { readSessionIndex } from "../../../../src/gui/host/catalog/session-index.ts";
import { GuiHistory } from "../../../../src/gui/shared/projection/history.ts";
import { GuiPayloads } from "../../../../src/gui/shared/projection/payloads.ts";
import { createWorkspaceManager, openHistoryManager } from "../../../../src/harness/runtime/workspace-bindings/location.ts";
import { applyPersistedToolPruning } from "../../../../src/harness/context/prune/state.ts";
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
	expect(manager.buildSessionProjection().messages).toMatchObject(expected);
	const parent = manager.getLeafId();
	if (version === "v2") expect(parent).toBe("hook");
	const prefix = await readFile(new URL(name, samples), "utf8");
	expect(await readFile(copy, "utf8")).toBe(prefix);
	const next = { role: "user" as const, content: "继续", timestamp: 3 };
	const id = manager.appendMessage(next).id;
	const reopened = openHistoryManager(copy);
	expect(reopened.getLeafEntry()).toMatchObject({ id, parentId: parent });
	expect(reopened.buildSessionProjection().messages).toMatchObject([...expected, next]);
	expect((await readFile(copy, "utf8")).startsWith(prefix)).toBe(true);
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
	const ctx = manager.buildSessionProjection();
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
		else expect(manager.buildSessionProjection().messages).toEqual([]);
		const parent = target === file ? "edited" : null;
		const prefix = manager === fresh ? "" : await readFile(target, "utf8");
		const question = { role: "user" as const, content: "CONTINUE", timestamp: 8 };
		const id = manager.appendMessage(question).id;
		const reopened = openHistoryManager(target);
		expect(reopened.getHeader()).toMatchObject({ version: 3, id: manager.getSessionId() });
		expect(reopened.getLeafId()).toBe(id);
		expect(reopened.getLeafEntry()).toMatchObject({ parentId: parent, message: question });
		const next = applyPersistedToolPruning(reopened.buildSessionProjection().messages, reopened.getBranch());
		expect(next).toMatchObject(target === file ? [alpha, edited, question] : [question]);
		expect((await readFile(target, "utf8")).startsWith(prefix)).toBe(true);
	}
});


it("选定分支导出保留附加字段，导入换会话身份但不换条目身份", async () => {
	const lines = (await readFile(file, "utf8")).trimEnd().split("\n");
	const header = JSON.parse(lines.shift() ?? "");
	const title = JSON.parse(lines.shift() ?? "");
	lines.unshift(JSON.stringify({ ...title, external: ["标题附加字段"] }));
	const prefix = [JSON.stringify({ ...header, external: { fields: [1, 2] } }), ...lines].join("\n") + "\n";
	await writeFile(file, prefix);
	const original = openHistoryManager(file);
	original.branch("restored");
	const state = original.appendCustomEntry("external-state", { nested: ["原始数据"] }).id;
	const before = await readFile(file);
	const serialized = serializeSessionBranch(original);
	const imported = await importSession(serialized, { cwd: temp.path, sdkCwd: temp.path });
	expect(imported.getSessionId()).not.toBe(original.getSessionId());
	expect(imported.getHeader()).toMatchObject({ cwd: temp.path, external: { fields: [1, 2] } });
	expect(imported.getEntries()).toEqual(original.getBranch());
	expect(imported.getLeafId()).toBe(state);
	expect(imported.getEntry("title")).toMatchObject({ external: ["标题附加字段"] });
	expect(imported.getEntry("other-system")).toBeUndefined();
	expect(imported.buildSessionProjection()).toEqual(original.buildSessionProjection());
	expect(JSON.stringify(imported.buildSessionProjection().messages)).not.toContain("原始数据");
	const target = imported.getSessionFile();
	if (!target) throw new Error("缺少导入文件");
	expect(openHistoryManager(target).getEntries()).toEqual(original.getBranch());
	expect(await readFile(file)).toEqual(before);
});

it("新建树与原地打开的 v3 树按相同分支续写、关闭后投影等价", async () => {
	const fresh = createWorkspaceManager({ cwd: temp.path, sdkCwd: temp.path });
	const saved = openHistoryManager(empty);
	for (const manager of [fresh, saved]) {
		const root = manager.appendMessage({ role: "user", content: "共同前缀", timestamp: 1 }).id;
		manager.appendThinkingLevelChange("off");
		manager.appendMessage({ role: "user", content: "兄弟分支", timestamp: 2 });
		manager.branch(root);
		manager.appendThinkingLevelChange("high");
		manager.appendContextEdit(root, { content: "模型前缀" });
		manager.appendMessage({ role: "user", content: "续写", timestamp: 3 });
	}
	const reopen = (manager: typeof fresh) => {
		const path = manager.getSessionFile();
		if (!path) throw new Error("缺少会话文件");
		return openHistoryManager(path);
	};
	const a = reopen(fresh), b = reopen(saved);
	expect(a.getBranch().map(e => e.type)).toEqual(b.getBranch().map(e => e.type));
	const { model, thinkingLevel, messages } = a.buildSessionProjection();
	expect(b.buildSessionProjection()).toMatchObject({ model, thinkingLevel, messages });
	expect(a.buildSessionProjection()).toMatchObject({ thinkingLevel: "high", messages: [{ content: "模型前缀" }, { content: "续写" }] });
});
