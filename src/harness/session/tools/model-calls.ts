import assert from "node:assert/strict";
import { runToolCall, type AgentState, type AgentToolCall, type RunToolCallOptions } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { SubagentRun } from "../../tools/subagent/types.ts";
import type { ToolExecutionEndEvent } from "../events.ts";
import type { ToolCheckpoint } from "../turn/pause.ts";
import type { WorkspaceSession } from "../workspace-session.ts";

const delegateParameters = {};

export function executableCalls({ stopReason, content }: AssistantMessage) {
	const calls = new Map<string, AgentToolCall>();
	// 截断的回复由 SDK 逐条拒绝，不参与执行和批量诊断。
	if (stopReason === "error" || stopReason === "aborted" || stopReason === "length") return { calls };
	for (const call of content) {
		if (call.type !== "toolCall") continue;
		if (!call.id || calls.has(call.id)) return { error: `Missing or duplicate tool call ID: ${call.id}` };
		calls.set(call.id, call);
	}
	return { calls };
}

/** SDK 先预检全部调用，再并行进入代理，最后按回复顺序提交结果。每次请求只执行一批。 */
export class ModelToolCalls {
	private readonly results = new Map<string, ToolExecutionEndEvent>();
	private readonly deferred = new Map<string, SubagentRun | undefined>();
	private plan?: { groups: AgentToolCall[][]; assistantMessage: AssistantMessage; assistantId: string; signal: AbortSignal };
	private running?: Promise<void>;
	checkpoint?: ToolCheckpoint;

	constructor(private readonly session: WorkspaceSession, private readonly context: Pick<AgentState, "messages" | "tools">,
		private readonly previous?: ReadonlyMap<string, SubagentRun>) {}

	delegates(): AgentState["tools"] {
		// 模型声明来自会话消息。真实的参数修复、校验和审批只在组内执行。
		return this.context.tools.map(({ name, label, description }) => ({
			name, label, description, parameters: delegateParameters,
			execute: async id => {
				const { result, isError } = await this.result(id);
				return isError ? { ...result, isError: true } : result;
			},
		}));
	}

	prepare(assistantMessage: AssistantMessage, assistantId: string, signal: AbortSignal): boolean {
		const { calls, error } = executableCalls(assistantMessage);
		if (!calls) throw new Error(error);
		if (!calls.size) return false;
		this.schedule(calls.values(), assistantMessage, assistantId, signal);
		return true;
	}

	schedule(calls: Iterable<AgentToolCall>, assistantMessage: AssistantMessage, assistantId: string, signal: AbortSignal) {
		const groups: AgentToolCall[][] = [];
		let parallel: AgentToolCall[] = [];
		for (const call of calls) {
			if (this.session.loadout.isSequential(call.name)) {
				groups.push([call]);
				parallel = [];
			} else {
				if (!parallel.length) groups.push(parallel);
				parallel.push(call);
			}
		}
		this.plan = { groups, assistantMessage, assistantId, signal };
	}

	end(event: ToolExecutionEndEvent) {
		// 预检直接拒绝的调用不会进入代理。代理自身的结束事件已在组内发布。
		if (!this.running) this.results.set(event.toolCallId, event);
	}

	resumeRun(id: string) { return this.previous?.get(id); }
	defer(id: string, run = this.resumeRun(id)) { this.deferred.set(id, run); }

	recordResult(id: string, resultId: string) {
		if (!this.deferred.has(id)) return;
		assert(this.plan);
		this.checkpoint ??= { kind: "tools", assistantId: this.plan.assistantId, pending: [] };
		const run = this.deferred.get(id);
		this.checkpoint.pending.push(run ? { resultId, run } : { resultId });
	}

	async message(id: string): Promise<ToolResultMessage> {
		const { toolCallId, toolName, result, isError } = await this.result(id);
		return { role: "toolResult", toolCallId, toolName, content: result.content, details: result.details,
			isError, timestamp: Date.now(), ...(result.usage && { usage: result.usage }) };
	}

	async commit(message: ToolResultMessage) {
		// 全部被预检拒绝时没有代理启动。执行层异常也在这里交回 SDK，而非作为工具失败提交。
		const { durationMs } = await this.result(message.toolCallId);
		if (durationMs === undefined) delete message.durationMs;
		else message.durationMs = durationMs;
	}

	private async result(id: string) {
		await (this.running ??= this.run());
		const outcome = this.results.get(id);
		assert(outcome);
		return outcome;
	}

	private postpone(call: AgentToolCall) {
		this.defer(call.id);
		this.results.set(call.id, { type: "tool_execution_end", toolCallId: call.id, toolName: call.name, isError: true,
			result: { content: [{ type: "text", text: "Paused" }], details: { status: "paused" } } });
	}

	private async run() {
		assert(this.plan);
		const { groups, assistantMessage, signal } = this.plan;
		const { context, session } = this;
		const hooks = session.loadout.hooks();
		// 组启动后只在等待审批或子代理主动暂停时推迟调用。
		const options: RunToolCallOptions = { ...hooks, tools: context.tools, context, assistantMessage, signal,
			beforeToolCall: async ctx => {
				try {
					return await hooks.beforeToolCall(ctx, signal);
				} catch (error) {
					if (session.suspension.requested && error === session.suspension.signal.reason) this.postpone(ctx.toolCall);
					throw error;
				}
			},
		};
		for (const group of groups) {
			if (session.suspension.requested) {
				for (const call of group) if (!this.results.has(call.id)) this.postpone(call);
				continue;
			}
			for (const call of group) {
				await session.publish({ type: "tool_execution_start", toolCallId: call.id, toolName: call.name, args: call.arguments });
			}
			if (!signal.aborted) await session.tools.captureGroup(group);
			const completed = await Promise.allSettled(group.map(call => this.runCall(call, options)));
			const failure = completed.find(item => item.status === "rejected");
			if (failure) throw failure.reason;
		}
	}

	private async runCall(call: AgentToolCall, options: RunToolCallOptions) {
		const rejected = this.results.get(call.id);
		if (rejected) return this.session.publish(rejected);
		const identity = { toolCallId: call.id, toolName: call.name };
		// SDK 在工具退出后才等待进度通知。立即接住异常，在结束事件完成清理后上报。
		let failure: { error: unknown } | undefined;
		const { result, isError, durationMs } = await runToolCall(call, {
			...options, onUpdate: partialResult => this.session.publish({ type: "tool_execution_update", ...identity, args: call.arguments, partialResult })
				.catch(error => { failure ??= { error }; }),
		});
		const end: ToolExecutionEndEvent = this.results.get(call.id) ?? { type: "tool_execution_end", ...identity, result, isError,
			...(durationMs !== undefined && { durationMs }) };
		this.results.set(call.id, end);
		await this.session.publish(end);
		if (failure) throw failure.error;
	}
}
