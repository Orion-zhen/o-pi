import path from "node:path";
import { expect, it } from "vitest";
import { SessionManager } from "../../../../../src/harness/session/history/manager.ts";
import { localSessionStorageKey } from "../../../../../src/harness/platform/storage/agent-paths.ts";
import { prepareRemoteSessionDir, remoteSessionStorageKey } from "../../../../../src/harness/workspace/remote/session-state/directory.ts";
import { subagentSessionFile } from "../../../../../src/harness/tools/subagent/session-file.ts";
import { SubagentRuns } from "../../../../../src/harness/runtime/host/projection/subagent-runs.ts";
import { SessionHistory } from "../../../../../src/harness/runtime/presentation/projection/history.ts";
import { MessagePayloads } from "../../../../../src/harness/runtime/presentation/projection/payloads.ts";
import { readSessionIndex } from "../../../../../src/harness/runtime/host/catalog/session-index.ts";
import { preserveEnv, useTempDir } from "../../../../helpers/lifecycle.ts";
import { assistant, shell } from "../../../../helpers/transcript-fixtures.ts";

const temp = useTempDir("opi-child-history-");
preserveEnv("PI_CODING_AGENT_DIR");
it("本地和 SSH 工作区可回放子会话，历史列表只列父会话", async () => {
	const agentDir = process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	const local = SessionManager.create(temp.path);
	local.appendMessage({ role: "user", content: "检查项目", timestamp: 1 });
	const target = { protocol: "ssh", authority: "host", path: "/src/project" } as const;
	const remote = await prepareRemoteSessionDir(agentDir, target);
	for (const [cwd, storageKey, workspace] of [
		[temp.path, () => localSessionStorageKey(temp.path), path.basename(local.getSessionDir())],
		[remote, () => remoteSessionStorageKey(target), path.join("ssh-workspaces", "host", "--src-project--")],
	] as const) {
		const runId = "same-run";
		const file = subagentSessionFile(storageKey(), runId);
		expect(file).toBe(path.join(agentDir, "subagent-runs", workspace, `${runId}.jsonl`));
		const manager = SessionManager.open(file, path.dirname(file), cwd);
		manager.appendMessage({ role: "user", content: "Task: 检查项目", timestamp: 2 });
		const reader = new SubagentRuns(storageKey, new MessagePayloads());
		expect(reader.read(runId, 0)).toMatchObject({ messages: [{ role: "user", content: "Task: 检查项目" }], live: false });
	}
	const reader = new SubagentRuns(() => localSessionStorageKey(temp.path), new MessagePayloads());
	expect(() => reader.read("../ssh-run", 0)).toThrow("Invalid subagent run ID");
	expect((await readSessionIndex()).files.map(entry => entry.path)).toEqual([local.getSessionFile()]);
});

it("子会话中途关闭释放未完成的工具进度", () => {
	const payloads = new MessagePayloads();
	const reader = new SubagentRuns(() => localSessionStorageKey(temp.path), payloads);
	const run = reader.observe("live");
	const tool = { toolCallId: shell.id, toolName: shell.name, args: shell.arguments };
	run.event({ type: "message_end", message: assistant([shell]) });
	run.event({ type: "tool_execution_start", ...tool });
	run.event({ type: "tool_execution_update", ...tool, partialResult: { content: [{ type: "text", text: "x".repeat(70_000) }] } });
	const id = reader.read("live", 0).liveTools[0]?.output?.fullId;
	if (!id) throw new Error("缺少进度引用");
	run.close();
	expect(() => payloads.toolOutput(id)).toThrow("工具结果已失效");
});

it("子会话脚本结束时，嵌套记录只带回有展示结果的调用", () => {
	const payloads = new MessagePayloads();
	const reader = new SubagentRuns(() => localSessionStorageKey(temp.path), payloads);
	const run = reader.observe("live");
	const root = { toolCallId: "code", toolName: "codemode" };
	const read = { path: "sample.ts" };
	const edit = { ...read, edits: [{ old: "old", new: "new", replace_all: true }] };
	const args = { code: `await tools.read(${JSON.stringify(read)}); await tools.edit(${JSON.stringify(edit)});` };
	run.event({ type: "message_end", message: assistant([{ type: "toolCall", id: root.toolCallId, name: root.toolName, arguments: args }]) });
	run.event({ type: "tool_execution_start", ...root, args });
	const calls = [
		{ id: "code/1", name: "read", arguments: read, status: "ok" as const },
		{ id: "code/2", name: "edit", arguments: edit, status: "ok" as const },
	];
	const diff = "-1 " + "old ".repeat(9_000) + "\n+1 " + "new ".repeat(9_000);
	for (const { id, name, arguments: args } of calls) {
		const child = { parentToolCallId: root.toolCallId, toolCallId: id, toolName: name };
		run.event({ type: "tool_execution_start", ...child, args });
		run.event({ type: "tool_execution_end", ...child, isError: false, result: { content: [], details: name === "edit" ? { diff } : {} } });
	}
	run.event({ type: "tool_execution_end", ...root, isError: false, result: { content: [] } });
	run.event({ type: "message_end", message: { role: "toolResult", ...root, isError: false, content: [], timestamp: 101,
		nestedCalls: { complete: true, calls } } });
	const page = reader.read("live", 1);
	const message = page.messages[0];
	expect(page.liveTools).toEqual([]);
	if (message?.role !== "toolResult") throw new Error("缺少工具结果");
	expect(message.nestedCalls?.calls).toEqual([calls[0], { ...calls[1], output: expect.any(Object) }]);
	const id = message.nestedCalls?.calls[1]?.output?.fullId;
	if (!id) throw new Error("缺少变更结果引用");
	expect(payloads.toolOutput(id)).toMatchObject({ view: "diff", details: { diff } });
	run.close();
});

it("重开父会话时只发送子任务摘要和回放入口，不重复传输模型正文", () => {
	const manager = SessionManager.create(temp.path, temp.path);
	const args = { agent: "scout", task: "检查项目" };
	manager.appendMessage(assistant([{ type: "toolCall", id: "call", name: "subagent", arguments: args }]));
	const text = "检查结果\n".repeat(16_000);
	const details = { ...args, runId: "child", warnings: [], durationMs: 20, status: "completed", exitCode: 0,
		sessionFile: "child.jsonl", output: text, stderr: "private log" };
	manager.appendMessage({ role: "toolResult", toolName: "subagent", toolCallId: "call", timestamp: 101, content: [{ type: "text", text }], details, isError: false });
	const file = manager.getSessionFile();
	const result = new SessionHistory(new MessagePayloads()).project(SessionManager.open(file)).entries.at(-1)?.messages[0];
	if (result?.role !== "toolResult") throw new Error("缺少子代理结果");
	expect(result.output.fullId).toBeUndefined();
	expect(result.output.preview).toMatchObject({ view: "subagent", content: [], error: "", details: {
		status: "completed", runId: "child", task: args.task, output: text.slice(0, 320),
	} });
	expect(result.output.preview.details).not.toHaveProperty("stderr");
	expect(result.output.preview.details).not.toHaveProperty("sessionFile");
});
