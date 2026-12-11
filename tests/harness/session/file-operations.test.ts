// Pi 1.9.1: packages/coding-agent/test/session-manager/{file-operations,tree-traversal,custom-session-id}.test.ts
// MIT，见 src/harness/session/LICENSE。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { SessionManager } from "../../../src/harness/session/manager.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("opi-native-tree-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR");
beforeEach(() => {
	setTestHome(temp.path);
	process.env.PI_CODING_AGENT_DIR = join(temp.path, "agent");
});
const question = (content: string) => ({ role: "user" as const, content, timestamp: 1 });
function pathOf(manager: SessionManager) {
	const file = manager.getSessionFile();
	if (!file) throw new Error("缺少持久化路径。");
	return file;
}

it.each(["", "\n{\"type\":", "\n坏行\n{\"type\":"])('读取未终止的尾行 %j 不写文件，追加时隔开尾行', tail => {
	const file = join(temp.path, "tail.jsonl");
	const prefix = JSON.stringify({ type: "session", version: 3, id: "old", cwd: temp.path }) + "\n"
		+ JSON.stringify({ type: "message", id: "q", parentId: null, message: question("旧问题") }) + tail;
	writeFileSync(file, prefix);
	const manager = SessionManager.open(file);
	expect(manager.buildSessionContext().messages).toEqual([question("旧问题")]);
	expect(readFileSync(file, "utf8")).toBe(prefix);
	const id = manager.appendMessage(question("新问题"));
	expect(readFileSync(file, "utf8").startsWith(prefix + '\n{"type":')).toBe(true);
	const reopened = SessionManager.open(file);
	expect(reopened.getBranch().map(e => e.id)).toEqual(["q", id]);
	expect(reopened.buildSessionContext().messages).toEqual([question("旧问题"), question("新问题")]);
});

it("打开空文件不改写，首条追加保留指定路径；非空的无效文件不被覆盖", () => {
	const file = join(temp.path, "explicit.jsonl");
	writeFileSync(file, "");
	const manager = SessionManager.open(file);
	expect(readFileSync(file, "utf8")).toBe("");
	manager.appendMessage(question("first"));
	expect(SessionManager.open(file).getSessionId()).toBe(manager.getSessionId());
	writeFileSync(file, '{"type":"not-session"}');
	expect(() => SessionManager.open(file)).toThrow("not a valid pi session");
	expect(readFileSync(file, "utf8")).toBe('{"type":"not-session"}');
});

it("首写与随后追加失败都不推进叶节点，重试不丢首条未回复的问题", () => {
	const manager = SessionManager.create(temp.path);
	const file = pathOf(manager);
	const model = manager.appendModelChange("fixture", "patch");
	const level = manager.appendThinkingLevelChange("high");
	expect(existsSync(manager.getSessionDir())).toBe(false);
	mkdirSync(file, { recursive: true });
	expect(() => manager.appendMessage(question("未写入"))).toThrow();
	expect(manager.getLeafId()).toBe(level);
	rmdirSync(file);
	const first = manager.appendMessage(question("已写入"));
	expect(SessionManager.open(file).getBranch().map(e => e.id)).toEqual([model, level, first]);
	const prefix = readFileSync(file, "utf8");
	renameSync(file, file + ".saved");
	mkdirSync(file);
	expect(() => manager.branchWithSummary(model, "未写入的分支摘要")).toThrow();
	expect(manager.getLeafId()).toBe(first);
	expect(manager.getEntries().map(e => e.id)).toEqual([model, level, first]);
	rmdirSync(file);
	renameSync(file + ".saved", file);
	const next = manager.appendMessage(question("继续"));
	const reopened = SessionManager.open(file);
	expect(reopened.getLeafEntry()).toMatchObject({ id: next, parentId: first });
	expect(readFileSync(file, "utf8").startsWith(prefix)).toBe(true);
});

it("重命名后按头部 ID 和工作区查找，fork 保留工具、摘要和独立用量条目", () => {
	const dir = join(temp.path, "shared");
	const cwd = join(temp.path, "workspace");
	const manager = SessionManager.create(cwd, dir, { id: "custom-id" });
	const root = manager.appendMessage(question("question"));
	const usage = { input: 10, output: 20, cacheRead: 30, cacheWrite: 40, totalTokens: 100,
		cost: { input: 0.1, output: 0.2, cacheRead: 0.3, cacheWrite: 0.4, total: 1 } };
	manager.appendMessage({ role: "toolResult", toolCallId: "call-1", toolName: "codemode", content: [], isError: false, usage, timestamp: 2 });
	manager.appendCompaction("summary", root, 100, undefined, false, usage);
	const abandoned = manager.appendUsage("cache_warm", "fixture", "patch", usage);
	const leaf = manager.branchWithSummary(root, "另一条路径", undefined, false, usage);
	const file = join(dir, "renamed.jsonl");
	renameSync(pathOf(manager), file);
	expect(SessionManager.findById(cwd, "custom-id", dir)).toBe(file);
	expect(SessionManager.findById(temp.path, "custom-id", dir)).toBeUndefined();
	const reopened = SessionManager.open(file, dir);
	expect(reopened.getEntries()).toEqual(manager.getEntries());
	expect(reopened.getLeafEntry()).toMatchObject({ id: leaf, parentId: root, fromId: abandoned.id, usage });
	const clone = SessionManager.forkFrom(file, temp.path, dir);
	expect(clone.getSessionId()).not.toBe(reopened.getSessionId());
	expect(clone.getEntries()).toEqual(reopened.getEntries());
	clone.createBranchedSession(leaf);
	expect(SessionManager.open(pathOf(clone)).getBranch().map(e => e.id)).toEqual([root, leaf]);
	expect(reopened.getEntries().map(e => e.type)).toEqual(["message", "message", "compaction", "usage", "branch_summary"]);
});
