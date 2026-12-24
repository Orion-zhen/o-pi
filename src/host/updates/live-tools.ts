import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { ToolExecutionStartEvent, ToolExecutionUpdateEvent, ToolExecutionEndEvent } from "../../harness/session/events.ts";
import type { LiveTool } from "../../protocol/session-snapshot.ts";
import type { NestedCallView, ToolOutputView } from "../../protocol/messages.ts";
import type { AttachmentStore } from "../history/attachment-store.ts";
import { nestedMutation } from "../../harness/session/history/nested-mutation.ts";

type ToolEvent = ToolExecutionStartEvent | ToolExecutionUpdateEvent | ToolExecutionEndEvent;
interface NestedCall { parent: string; value: NestedCallView }

/** 按 SDK 生命周期维护调用。界面只接收顶层工具及统一的嵌套记录。 */
export class LiveTools {
	private tools = new Map<string, LiveTool>();
	private nested = new Map<string, NestedCall>();

	constructor(private payloads: AttachmentStore) {}

	accept(event: ToolEvent): void {
		const { toolCallId: id, toolName: name, parentToolCallId: parent } = event;
		if (parent === undefined) {
			if (event.type === "tool_execution_end") {
				const { result, isError, durationMs } = event;
				const output = this.payloads.complete(id, name, structuredClone(result), isError);
				this.tools.set(id, { toolCallId: id, output, isError, ...(durationMs !== undefined && { durationMs }) });
			} else {
				const output = event.type === "tool_execution_update" ? this.payloads.progress(id, name, structuredClone(event.partialResult)) : undefined;
				this.tools.set(id, { toolCallId: id, output });
			}
			return;
		}
		if (event.type === "tool_execution_start") {
			this.nested.set(id, { parent, value: { id, name, status: "unfinished", arguments: structuredClone(event.args) } });
			return;
		}
		const current = this.nested.get(id);
		if (!current) throw new Error(`工具调用缺少起点: ${id}`);
		if (event.type === "tool_execution_update") {
			const output = this.payloads.progress(id, name, structuredClone(event.partialResult));
			current.value = { ...current.value, output };
			return;
		}
		const output = this.nestedOutput(event);
		current.value = { id, name, arguments: current.value.arguments, status: event.isError ? "error" : "ok",
			...(event.durationMs !== undefined && { durationMs: event.durationMs }), ...(output && { output }) };
	}

	/** 嵌套调用只临时展示失败和写入差异，父会话历史会从会话树恢复。 */
	private nestedOutput({ toolCallId: id, toolName, result, isError }: ToolExecutionEndEvent): ToolOutputView | undefined {
		if (isError) return this.payloads.progress(id, toolName, structuredClone(result), true);
		const mutation = nestedMutation(id, toolName, result);
		if (mutation) return this.payloads.progress(id, toolName, { content: [], details: { diff: mutation.diff } });
	}

	bind(message: ToolResultMessage): void {
		const tool = this.tools.get(message.toolCallId);
		if (tool?.isError !== undefined) this.payloads.results.set(message, tool.output);
	}

	retainNestedOutput(id: string): ToolOutputView | undefined {
		const call = this.nested.get(id)?.value;
		if (!call?.output || call.status === "unfinished") return;
		this.payloads.detachProgress(id);
		return call.output;
	}

	settle(id?: string): void {
		for (const root of id === undefined ? this.tools.keys() : [id]) {
			this.payloads.releaseProgress(root);
			this.tools.delete(root);
		}
		for (const [callId, call] of this.nested) {
			if (id !== undefined && call.parent !== id) continue;
			this.payloads.releaseProgress(callId);
			this.nested.delete(callId);
		}
	}

	project(): LiveTool[] {
		const groups = Map.groupBy(this.nested.values(), call => call.parent);
		return Array.from(this.tools.values(), tool => {
			const group = groups.get(tool.toolCallId);
			return group ? { ...tool, nestedCalls: { complete: false, calls: group.map(call => call.value) } } : tool;
		});
	}
}
