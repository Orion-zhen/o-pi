import { arr, compile, lit, obj, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { subagentRun, type SubagentRun } from "../../tools/subagent/types.ts";
import type { AgentToolCall } from "@earendil-works/pi-agent-core";
import type { SessionManager } from "../history/manager.ts";
import { executableCalls } from "../tools/model-calls.ts";
import type { SessionEntry } from "../history/types.ts";
import type { WorkspaceSession } from "../workspace-session.ts";

const PAUSE = "opi.pause";
const checkpoint = union([
	obj({ kind: lit("continue") }),
	obj({ kind: lit("tools"), assistantId: str(), pending: arr(obj({ resultId: str(), run: opt(subagentRun) }), { minItems: 1 }) }),
]);
const isCheckpoint = compile(checkpoint).check;
export type ToolCheckpoint = Extract<Static<typeof checkpoint>, { kind: "tools" }>;

/** 只解析当前分支末尾的检查点。结果条目 ID 按提交顺序保存，不依赖跨轮唯一的调用 ID。 */
export function readCheckpoint(manager: SessionManager) {
	let entry = manager.getLeafEntry();
	while (entry) {
		if (entry.type === "custom" && entry.customType === PAUSE) break;
		if (entry.type === "message" || entry.type === "custom_message" || entry.type === "compaction" || entry.type === "branch_summary") return;
		entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined;
	}
	if (!entry || !isCheckpoint(entry.data)) return;
	const { id, data } = entry;
	if (data.kind === "continue") return { id, kind: data.kind };
	const { assistantId } = data;
	const [assistant, ...entries] = manager.getBranch(undefined, assistantId);
	if (assistant?.id !== assistantId || assistant.type !== "message" || assistant.message.role !== "assistant") return;
	const { message } = assistant;
	const { calls } = executableCalls(message);
	if (!calls) return;
	const pending: AgentToolCall[] = [];
	const runs = new Map<string, SubagentRun>();
	let parentId = assistantId;
	const replacements = new Map<string, string>();
	const tail: SessionEntry[] = [];
	for (const item of entries) {
		if (item.id === id) continue;
		const next = data.pending[pending.length];
		if (item.id === next?.resultId) {
			if (item.type !== "message" || item.message.role !== "toolResult") return;
			const { toolCallId, toolName } = item.message;
			const call = calls.get(toolCallId);
			if (!call || call.name !== toolName) return;
			if (next.run) {
				if (toolName !== "subagent") return;
				if (next.run.kind === "resume" && call.arguments.profile && !next.run.selection.profile) return;
				runs.set(toolCallId, next.run);
			}
			calls.delete(toolCallId);
			pending.push(call);
			replacements.set(item.id, toolCallId);
		}
		if (pending.length) tail.push(item);
		else parentId = item.id;
	}
	if (pending.length !== data.pending.length) return;
	return { id, kind: data.kind, assistantId, message, pending, runs, replacements, parentId, tail };
}

export type ResumePlan = NonNullable<ReturnType<typeof readCheckpoint>>;

export class SessionPause {
	private controller = new AbortController();
	constructor(private session: WorkspaceSession) {}

	get signal() { return this.controller.signal; }
	get requested() { return this.signal.aborted && !this.session.abortRequested; }
	request() { this.controller.abort(new DOMException("正在暂停，请稍后再发送。", "AbortError")); }

	finish(tools: ToolCheckpoint | undefined) {
		if (!this.signal.aborted) return;
		this.controller = new AbortController();
		const { session } = this;
		if (session.abortRequested || session.canResume) return;
		if (!tools) {
			const last = session.messages.findLast(m => m.role === "assistant" || m.role === "toolResult" || m.role === "user");
			if (!last || last.role === "assistant") return;
		}
		session.appendEntry(PAUSE, tools ?? { kind: "continue" });
	}
}
