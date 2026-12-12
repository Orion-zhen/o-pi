import type { ToolExecutionStartEvent, ToolExecutionUpdateEvent, ToolExecutionEndEvent } from "../../../session/events.ts";
import type { LiveTool } from "../../presentation/protocol/state.ts";
import type { NestedCallView, ToolOutputView } from "../../presentation/messages/types.ts";
import type { MessagePayloads } from "../../presentation/projection/payloads.ts";
import { nestedMutation } from "../../../session/history/nested-mutation.ts";

type ToolEvent = ToolExecutionStartEvent | ToolExecutionUpdateEvent | ToolExecutionEndEvent;
interface LiveCall { rootId: string; value: NestedCallView }

/** 按 SDK 生命周期维护调用。界面只接收顶层工具及统一的嵌套记录。 */
export class LiveTools {
	private calls = new Map<string, LiveCall>();

	constructor(private payloads: MessagePayloads) {}

	get size(): number {
		let size = 0;
		for (const { rootId } of this.calls.values()) if (this.get(rootId).value.status === "unfinished") size++;
		return size;
	}

	accept(event: ToolEvent): void {
		const id = event.toolCallId;
		if (event.type === "tool_execution_start") {
			const rootId = event.parentToolCallId === undefined ? id : this.get(event.parentToolCallId).rootId;
			this.calls.set(id, { rootId, value: { id, name: event.toolName, status: "unfinished",
				...(rootId !== id && { arguments: structuredClone(event.args) }),
			} });
			return;
		}
		const current = this.get(id);
		if (event.type === "tool_execution_update") {
			const output = this.payloads.progress(id, event.toolName, structuredClone(event.partialResult));
			current.value = { ...current.value, output };
			return;
		}
		const output = this.finalOutput(current.rootId, event);
		const { output: _progress, ...value } = current.value;
		current.value = { ...value, name: event.toolName, status: event.isError ? "error" : "ok",
			...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
			...(output ? { output } : {}),
		};
	}

	private finalOutput(rootId: string, event: ToolExecutionEndEvent): ToolOutputView | undefined {
		const { toolCallId: id, toolName, result, isError } = event;
		if (id === rootId) return this.payloads.retainResult(id, toolName, structuredClone(result), isError);
		// 嵌套调用只临时展示失败和写入差异，父会话历史会从会话树恢复。
		if (isError) return this.payloads.progress(id, toolName, structuredClone(result), true);
		const mutation = nestedMutation(id, toolName, result);
		if (mutation) return this.payloads.progress(id, toolName, { content: [], details: { diff: mutation.diff } });
	}

	retainNestedOutput(id: string): ToolOutputView | undefined {
		const call = this.calls.get(id)?.value;
		if (!call?.output || call.status === "unfinished") return;
		this.payloads.detachProgress(id);
		return call.output;
	}

	settle(id?: string): void {
		for (const [callId, call] of this.calls) {
			if (id !== undefined && call.rootId !== id) continue;
			this.payloads.releaseProgress(callId);
			this.calls.delete(callId);
		}
	}

	private get(id: string): LiveCall {
		const call = this.calls.get(id);
		if (!call) throw new Error(`工具调用缺少起点: ${id}`);
		return call;
	}

	project(): LiveTool[] {
		// 父调用先登记，更新时只替换其值，每组首项始终是顶层调用。
		const groups = Map.groupBy(this.calls.values(), call => call.rootId);
		return Array.from(groups, ([toolCallId, group]) => {
			const { status, durationMs, output } = this.get(toolCallId).value;
			const tool: LiveTool = { toolCallId, output };
			if (status !== "unfinished") tool.completion = { isError: status === "error", ...(durationMs !== undefined && { durationMs }) };
			if (group.length > 1) tool.nestedCalls = { complete: false, calls: group.slice(1).map(call => call.value) };
			return tool;
		});
	}
}
