import assert from "node:assert/strict";
import { runToolCall, type AgentState, type AgentToolCall, type RunToolCallOptions } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { ToolExecutionEndEvent } from "../events.ts";
import type { WorkspaceSession } from "../workspace-session.ts";

const delegateParameters = {};

/** SDK 先预检全部调用，再并行进入代理，最后按回复顺序提交结果。每次请求只执行一批。 */
export class ModelToolCalls {
	private readonly results = new Map<string, ToolExecutionEndEvent>();
	private plan?: { groups: AgentToolCall[][]; assistantMessage: AssistantMessage; signal: AbortSignal };
	private running?: Promise<void>;

	constructor(private readonly session: WorkspaceSession, private readonly context: Pick<AgentState, "messages" | "tools">) {}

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

	prepare(assistantMessage: AssistantMessage, signal: AbortSignal): boolean {
		// 截断的回复由 SDK 逐条拒绝，不参与执行和批量诊断。
		const { stopReason, content } = assistantMessage;
		if (stopReason === "error" || stopReason === "aborted" || stopReason === "length") return false;
		const ids = new Set<string>();
		const groups: AgentToolCall[][] = [];
		let parallel: AgentToolCall[] = [];
		for (const call of content) {
			if (call.type !== "toolCall") continue;
			if (!call.id || ids.has(call.id)) throw new Error(`Missing or duplicate tool call ID: ${call.id}`);
			ids.add(call.id);
			if (this.session.loadout.isSequential(call.name)) {
				groups.push([call]);
				parallel = [];
			} else {
				if (!parallel.length) groups.push(parallel);
				parallel.push(call);
			}
		}
		if (!groups.length) return false;
		this.plan = { groups, assistantMessage, signal };
		return true;
	}

	end(event: ToolExecutionEndEvent) {
		// 预检直接拒绝的调用不会进入代理。代理自身的结束事件已在组内发布。
		if (!this.running) this.results.set(event.toolCallId, event);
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

	private async run() {
		assert(this.plan);
		const { groups, assistantMessage, signal } = this.plan;
		const { context, session } = this;
		const options = { ...session.loadout.hooks(), tools: context.tools, context, assistantMessage, signal };
		for (const group of groups) {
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
		const end: ToolExecutionEndEvent = { type: "tool_execution_end", ...identity, result, isError, ...(durationMs !== undefined && { durationMs }) };
		this.results.set(call.id, end);
		await this.session.publish(end);
		if (failure) throw failure.error;
	}
}
