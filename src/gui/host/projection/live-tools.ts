import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { GuiLiveTool } from "../../shared/protocol/state.ts";
import type { GuiNestedCall, GuiToolOutput } from "../../shared/messages/types.ts";
import type { GuiPayloads } from "../../shared/projection/payloads.ts";
import { nestedMutation } from "../../../harness/session/history/nested-mutation.ts";

type ToolEvent = Extract<AgentEvent, { type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end" }> & { parentToolCallId?: string };
interface LiveCall { rootId: string; value: GuiNestedCall }

/** 按 SDK 生命周期维护调用。界面只接收顶层工具及统一的嵌套记录。 */
export class GuiLiveTools {
	private calls = new Map<string, LiveCall>();

	constructor(private payloads: GuiPayloads) {}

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
			this.calls.set(id, { ...current, value: { ...current.value,
				output: this.payloads.progress(id, event.toolName, structuredClone(event.partialResult)) } });
			return;
		}
		const output = this.finalOutput(current.rootId, event);
		const { output: _progress, ...value } = current.value;
		this.calls.set(id, { ...current, value: { ...value, name: event.toolName, status: event.isError ? "error" : "ok",
			...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
			...(output ? { output } : {}),
		} });
	}

	private finalOutput(rootId: string, event: Extract<ToolEvent, { type: "tool_execution_end" }>): GuiToolOutput | undefined {
		const { toolCallId: id, toolName, result, isError } = event;
		if (id === rootId) return this.payloads.retainResult(id, toolName, structuredClone(result), isError);
		// 嵌套调用只临时展示失败和写入差异，父会话历史会从会话树恢复。
		if (isError) return this.payloads.progress(id, toolName, structuredClone(result), true);
		const mutation = nestedMutation(id, toolName, result);
		if (mutation) return this.payloads.progress(id, toolName, { content: [], details: { diff: mutation.diff } });
	}

	retainNestedOutput(id: string): GuiToolOutput | undefined {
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

	project(): GuiLiveTool[] {
		const tools: GuiLiveTool[] = [];
		const nested = new Map<string, GuiNestedCall[]>();
		for (const { rootId, value } of this.calls.values()) {
			if (value.id === rootId) tools.push({
				toolCallId: value.id, output: value.output,
				...(value.status === "unfinished" ? {} : { completion: {
					isError: value.status === "error", ...(value.durationMs === undefined ? {} : { durationMs: value.durationMs }),
				} }),
			});
			else {
				const calls = nested.get(rootId);
				if (calls) calls.push(value);
				else nested.set(rootId, [value]);
			}
		}
		return tools.map((tool) => {
			const calls = nested.get(tool.toolCallId);
			return calls ? { ...tool, nestedCalls: { complete: false, calls } } : tool;
		});
	}
}
