import path from "node:path";
import { expect, it } from "vitest";
import { SessionManager } from "../../../../../src/harness/session/history/manager.ts";
import { SessionHistory } from "../../../../../src/harness/runtime/presentation/projection/history.ts";
import { MessagePayloads } from "../../../../../src/harness/runtime/presentation/projection/payloads.ts";
import { nestedMutation, NESTED_MUTATION_ENTRY } from "../../../../../src/harness/session/history/nested-mutation.ts";
import { localSessionStorageKey } from "../../../../../src/harness/platform/storage/agent-paths.ts";
import { subagentSessionFile } from "../../../../../src/harness/tools/subagent/session-file.ts";
import { SubagentRuns } from "../../../../../src/harness/runtime/host/projection/subagent-runs.ts";
import { preserveEnv, useTempDir } from "../../../../helpers/lifecycle.ts";
import { assistant } from "../../../../helpers/transcript-fixtures.ts";

const temp = useTempDir("opi-nested-mutations-");
preserveEnv("PI_CODING_AGENT_DIR");
const diff = "-1 old\n+1 new";
const parent = assistant([{ type: "toolCall", id: "code", name: "codemode", arguments: { code: "await tools.edit(...)" } }]);

function appendResult(manager: SessionManager, name = "edit") {
	return manager.appendMessage({
		role: "toolResult", toolCallId: "code", toolName: "codemode", content: [], isError: false, timestamp: 101,
		nestedCalls: { complete: true, calls: [{ id: "code/1", name, status: "ok", arguments: { path: "a.ts" } }] },
	}).id;
}

it.each(["edit", "write"])("%s 的真实 diff 落盘恢复，不进入模型上下文", (name) => {
	const manager = SessionManager.create(temp.path, temp.path);
	manager.appendMessage(parent);
	const data = nestedMutation("code/1", name, { content: [], details: { diff } });
	expect(data).toBeDefined();
	manager.appendCustomEntry(NESTED_MUTATION_ENTRY, data);
	appendResult(manager, name);
	const file = manager.getSessionFile();
	const restored = SessionManager.open(file);
	const history = new SessionHistory(new MessagePayloads()).project(restored);
	const result = history.entries.flatMap((entry) => entry.messages).find((message) => message.role === "toolResult");
	expect(result).toMatchObject({ nestedCalls: { calls: [{ output: { preview: { details: { diff } } } }] } });
	expect(JSON.stringify(restored.buildSessionProjection().messages)).not.toContain(diff);
});

it("切换分支不会把另一分支的同名调用 diff 带入结果", () => {
	const manager = SessionManager.create(temp.path, temp.path);
	const root = manager.appendMessage(parent).id;
	manager.appendCustomEntry(NESTED_MUTATION_ENTRY, nestedMutation("code/1", "edit", { content: [], details: { diff } }));
	const first = appendResult(manager);
	manager.branch(root);
	const second = appendResult(manager);
	const history = new SessionHistory(new MessagePayloads()).project(manager);
	const result = (id: string) => history.entries.find((entry) => entry.id === id)?.messages[0];
	expect(result(first)).toMatchObject({ nestedCalls: { calls: [{ output: { preview: { details: { diff } } } }] } });
	expect(result(second)).toMatchObject({ nestedCalls: { calls: [{ id: "code/1" }] } });
	expect(JSON.stringify(result(second))).not.toContain(diff);
});

it("子会话回放可查看脚本编辑产生的 diff", () => {
	process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	const storageKey = () => localSessionStorageKey(temp.path);
	const file = subagentSessionFile(storageKey(), "child");
	const manager = SessionManager.open(file, path.dirname(file), temp.path);
	manager.appendMessage(parent);
	manager.appendCustomEntry(NESTED_MUTATION_ENTRY, nestedMutation("code/1", "edit", { content: [], details: { diff } }));
	appendResult(manager);

	const { messages } = new SubagentRuns(storageKey, new MessagePayloads()).read("child", 0);
	expect(messages.at(-1)).toMatchObject({ role: "toolResult", nestedCalls: { calls: [
		{ name: "edit", output: { preview: { view: "diff", details: { diff } } } },
	] } });
});

it("大 diff 使用既有载荷引用，不塞入历史快照", () => {
	const manager = SessionManager.create(temp.path, temp.path);
	manager.appendMessage(parent);
	const large = "+ inserted line\n".repeat(10_000);
	manager.appendCustomEntry(NESTED_MUTATION_ENTRY, nestedMutation("code/1", "write", { content: [], details: { diff: large } }));
	appendResult(manager, "write");
	const payloads = new MessagePayloads();
	const history = new SessionHistory(payloads).project(manager);
	const result = history.entries.flatMap((entry) => entry.messages).find((message) => message.role === "toolResult");
	const output = result?.role === "toolResult" ? result.nestedCalls?.calls[0]?.output : undefined;
	if (!output?.fullId) throw new Error("缺少大 diff 引用");
	expect(payloads.toolOutput(output.fullId).details).toEqual({ diff: large });
	expect(JSON.stringify(history)).not.toContain(large);
});
