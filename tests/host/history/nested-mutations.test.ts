import path from "node:path";
import { expect, it } from "vitest";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { TranscriptHistory } from "../../../src/host/history/projection.ts";
import { AttachmentStore } from "../../../src/host/history/attachment-store.ts";
import { nestedMutation, NESTED_MUTATION_ENTRY } from "../../../src/harness/session/history/nested-mutation.ts";
import { localSessionStorageKey } from "../../../src/harness/platform/storage/agent-paths.ts";
import { subagentSessionFile } from "../../../src/harness/tools/subagent/session-file.ts";
import { SubagentRuns } from "../../../src/host/updates/subagent-runs.ts";
import { preserveEnv, useTempDir } from "../../helpers/lifecycle.ts";
import { assistant } from "../../helpers/transcript-fixtures.ts";

const temp = useTempDir("opi-nested-mutations-");
preserveEnv("PI_CODING_AGENT_DIR");
const diff = "-1 old\n+1 new";
const edit = { path: "a.ts", edits: [{ old: "old", new: "new" }] };
const parent = assistant([{ type: "toolCall", id: "code", name: "codemode", arguments: { code: `await tools.edit(${JSON.stringify(edit)});` } }]);

function appendResult(manager: SessionManager) {
	return manager.appendMessage({
		role: "toolResult", toolCallId: "code", toolName: "codemode", content: [], isError: false, timestamp: 101,
		nestedCalls: { complete: true, calls: [{ id: "code/1", name: "edit", status: "ok", arguments: edit }] },
	}).id;
}

it("切换分支不会把另一分支的同名调用 diff 带入结果", () => {
	const manager = SessionManager.create(temp.path, temp.path);
	const root = manager.appendMessage(parent).id;
	manager.appendCustomEntry(NESTED_MUTATION_ENTRY, nestedMutation("code/1", "edit", { content: [], details: { diff } }));
	const first = appendResult(manager);
	manager.branch(root);
	const second = appendResult(manager);
	const history = new TranscriptHistory(new AttachmentStore()).project(manager);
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

	const { messages } = new SubagentRuns(storageKey, new AttachmentStore()).read("child", 0);
	expect(messages.at(-1)).toMatchObject({ role: "toolResult", nestedCalls: { calls: [
		{ name: "edit", output: { preview: { view: "diff", details: { diff } } } },
	] } });
});

it("重开后可按引用查看大 diff，不将差异写入快照或模型上下文", () => {
	const manager = SessionManager.create(temp.path, temp.path);
	manager.appendMessage(parent);
	const large = "+ inserted line\n".repeat(10_000);
	manager.appendCustomEntry(NESTED_MUTATION_ENTRY, nestedMutation("code/1", "edit", { content: [], details: { diff: large } }));
	appendResult(manager);
	const restored = SessionManager.open(manager.getSessionFile());
	const payloads = new AttachmentStore();
	const history = new TranscriptHistory(payloads).project(restored);
	const result = history.entries.flatMap((entry) => entry.messages).find((message) => message.role === "toolResult");
	const output = result?.role === "toolResult" ? result.nestedCalls?.calls[0]?.output : undefined;
	if (!output?.fullId) throw new Error("缺少大 diff 引用");
	expect(payloads.toolOutput(output.fullId).details).toEqual({ diff: large });
	expect(JSON.stringify(history)).not.toContain("inserted line");
	expect(JSON.stringify(restored.buildSessionProjection().messages)).not.toContain("inserted line");
});
