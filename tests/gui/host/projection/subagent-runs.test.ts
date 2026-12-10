import path from "node:path";
import { expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { localSessionStorageKey } from "../../../../src/harness/storage/sdk-paths.ts";
import { prepareRemoteSessionDir, remoteSessionStorageKey } from "../../../../src/harness/remote-workspaces/session-state/directory.ts";
import { subagentSessionFile } from "../../../../src/harness/subagent/session-file.ts";
import { GuiSubagentRuns } from "../../../../src/gui/host/projection/subagent-runs.ts";
import { GuiHistory } from "../../../../src/gui/host/projection/history.ts";
import { GuiPayloads } from "../../../../src/gui/host/projection/payloads.ts";
import { readSessionIndex } from "../../../../src/gui/host/catalog/session-index.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";
import { assistant } from "../../helpers/transcript-fixtures.ts";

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
		const reader = new GuiSubagentRuns(storageKey, new GuiPayloads());
		expect(reader.read(runId, 0)).toMatchObject({ messages: [{ role: "user", content: "Task: 检查项目" }], live: false });
	}
	const reader = new GuiSubagentRuns(() => localSessionStorageKey(temp.path), new GuiPayloads());
	expect(() => reader.read("../ssh-run", 0)).toThrow("Invalid subagent run ID");
	expect((await SessionManager.listAll()).map(session => session.path)).toEqual([local.getSessionFile()]);
	expect((await readSessionIndex()).files.map(entry => entry.path)).toEqual([local.getSessionFile()]);
});

it("子会话脚本结束时，嵌套记录只带回有展示结果的调用", () => {
	const reader = new GuiSubagentRuns(() => localSessionStorageKey(temp.path), new GuiPayloads());
	const run = reader.observe("live");
	const root = { toolCallId: "code", toolName: "codemode" };
	run.event({ type: "tool_execution_start", ...root, args: {} });
	const calls = [{ id: "code/1", name: "read", status: "ok" }, { id: "code/2", name: "edit", status: "ok" }] as const;
	const diff = "-1 old\n+1 new";
	for (const { id, name } of calls) {
		const child = { parentToolCallId: root.toolCallId, toolCallId: id, toolName: name };
		run.event({ type: "tool_execution_start", ...child, args: { path: "sample.ts" } });
		run.event({ type: "tool_execution_end", ...child, isError: false, result: { content: [], details: name === "edit" ? { diff } : {} } });
	}
	run.event({ type: "tool_execution_end", ...root, isError: false, result: { content: [] } });
	run.event({ type: "message_end", message: { role: "toolResult", ...root, isError: false, content: [], timestamp: 1,
		nestedCalls: { complete: true, calls: [...calls] } } });
	const page = reader.read("live", 0);
	const message = page.messages[0];
	expect(page.liveTools).toEqual([]);
	expect(message?.role === "toolResult" && message.nestedCalls?.calls).toEqual([
		calls[0], { ...calls[1], output: expect.objectContaining({ preview: expect.objectContaining({ view: "diff", details: { diff } }) }) },
	]);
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
	if (!file) throw new Error("缺少父会话文件");
	const result = new GuiHistory(new GuiPayloads()).project(SessionManager.open(file)).entries.at(-1)?.messages[0];
	if (result?.role !== "toolResult") throw new Error("缺少子代理结果");
	expect(result.output.fullId).toBeUndefined();
	expect(result.output.preview).toMatchObject({ view: "subagent", content: [], error: "", details: {
		status: "completed", runId: "child", task: args.task, output: text.slice(0, 320),
	} });
	expect(result.output.preview.details).not.toHaveProperty("stderr");
	expect(result.output.preview.details).not.toHaveProperty("sessionFile");
});
