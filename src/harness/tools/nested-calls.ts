import type {
	AgentEvent,
	AgentToolCall,
	AgentToolCallOutcome,
	RunToolCallOptions,
} from "@earendil-works/pi-agent-core";
import { contentText, type JsonObject, type NestedToolCallRecord, type NestedToolCalls, type ToolResultMessage, type Usage } from "@earendil-works/pi-ai";
import { combineUsage } from "../models/requests/usage.ts";
import type { ToolInfo } from "./discovery/directory.ts";

const NESTED_CALL_LIMITS = {
	maxCalls: 256,
	maxArgumentBytesPerCall: 8 * 1024,
	maxArgumentBytesTotal: 32 * 1024,
	maxErrorChars: 500,
} as const;

class NestedCallRecorder {
	private readonly calls: NestedToolCallRecord[] = [];
	private complete = true;
	private argumentBytes = 0;
	nextId = 1;
	usage: Usage | undefined;

	start(toolCall: AgentToolCall): NestedToolCallRecord | undefined {
		if (this.calls.length >= NESTED_CALL_LIMITS.maxCalls) {
			this.complete = false;
			return undefined;
		}
		const record: NestedToolCallRecord = { id: toolCall.id, name: toolCall.name, status: "unfinished" };
		const json = JSON.stringify(toolCall.arguments);
		const bytes = Buffer.byteLength(json);
		if (
			bytes > NESTED_CALL_LIMITS.maxArgumentBytesPerCall ||
			this.argumentBytes + bytes > NESTED_CALL_LIMITS.maxArgumentBytesTotal
		) {
			record.argumentsBytes = bytes;
			this.complete = false;
		} else {
			record.arguments = JSON.parse(json) as JsonObject;
			this.argumentBytes += bytes;
		}
		this.calls.push(record);
		return record;
	}

	finish(record: NestedToolCallRecord | undefined, startedAt: number, { isError, result }: AgentToolCallOutcome) {
		if (result.usage) this.usage = this.usage ? combineUsage(this.usage, result.usage) : result.usage;
		if (!record) return;
		record.status = isError ? "error" : "ok";
		record.durationMs = Math.round(performance.now() - startedAt);
		if (isError) {
			const text = contentText(result.content);
			if (text) record.error = text.slice(0, NESTED_CALL_LIMITS.maxErrorChars);
		}
	}

	snapshot(): NestedToolCalls {
		const calls = this.calls.map((call) => ({ ...call }));
		return { calls, complete: this.complete && calls.every((call) => call.status !== "unfinished") };
	}
}

export type CallTarget = ToolInfo | { name: string; resolve(): Promise<string> };

export type NestedToolExecutionEvent = Extract<AgentEvent, {
	type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end";
}> & { parentToolCallId: string };

interface NestedToolCallHost {
	isSequential(name: string): boolean;
	runToolCall(
		toolCall: AgentToolCall,
		parentToolCallId: string,
		signal: AbortSignal,
		onUpdate: NonNullable<RunToolCallOptions["onUpdate"]>,
	): Promise<AgentToolCallOutcome>;
	observe(event: NestedToolExecutionEvent): Promise<void>;
	emit(event: NestedToolExecutionEvent): void;
}

export class NestedToolCallRunner {
	private readonly scripts = new Map<string, NestedCallRecorder>();
	private queueTail = Promise.resolve();
	private readonly pending = new Set<Promise<AgentToolCallOutcome>>();

	constructor(private readonly host: NestedToolCallHost) {}

	async execute(parentToolCallId: string, target: CallTarget, args: unknown, signal: AbortSignal): Promise<AgentToolCallOutcome> {
		const call = this.run(parentToolCallId, target, args, signal);
		this.pending.add(call);
		try { return await call; } finally { this.pending.delete(call); }
	}

	async settle() { await Promise.allSettled(this.pending); }

	private async publish(event: NestedToolExecutionEvent) {
		await this.host.observe(event);
		this.host.emit(event);
	}

	private async run(parentToolCallId: string, target: CallTarget, args: unknown, signal: AbortSignal) {
		let script = this.scripts.get(parentToolCallId);
		if (!script) {
			script = new NestedCallRecorder();
			this.scripts.set(parentToolCallId, script);
		}
		const toolCall: AgentToolCall = {
			type: "toolCall",
			id: `${parentToolCallId}/${script.nextId++}`,
			name: target.name,
			arguments: (args ?? {}) as AgentToolCall["arguments"],
		};
		const record = script.start(toolCall);
		const startedAt = performance.now();
		const identity = { toolCallId: toolCall.id, parentToolCallId };
		const start = { type: "tool_execution_start" as const, ...identity, toolName: toolCall.name, args: toolCall.arguments };
		const finish = async (outcome: AgentToolCallOutcome) => {
			script.finish(record, startedAt, outcome);
			await this.publish({
				type: "tool_execution_end", ...identity, toolName: toolCall.name, result: outcome.result, isError: outcome.isError,
				...(outcome.durationMs === undefined ? {} : { durationMs: outcome.durationMs }),
			});
			return outcome;
		};

		if ("resolve" in target) {
			// 界面先展示等待，遥测的起止事件必须使用同一工具名。
			this.host.emit(start);
			try { toolCall.name = await target.resolve(); }
			catch (error) {
				await this.host.observe(start);
				const text = error instanceof Error ? error.message : String(error);
				return finish({ toolCall, isError: true, result: { content: [{ type: "text", text }], details: {} } });
			}
			if (record) record.name = toolCall.name;
			await this.host.observe({ ...start, toolName: toolCall.name });
		} else await this.publish(start);

		const run = () => this.host.runToolCall(toolCall, parentToolCallId, signal, partialResult =>
			this.publish({ type: "tool_execution_update", ...identity, toolName: toolCall.name, args: toolCall.arguments, partialResult }));
		return finish(await (this.host.isSequential(toolCall.name) ? this.enqueue(run) : run()));
	}

	private enqueue(run: () => Promise<AgentToolCallOutcome>) {
		const pending = this.queueTail.then(run);
		this.queueTail = pending.then(() => undefined, () => undefined);
		return pending;
	}

	attachTo(message: ToolResultMessage) {
		const script = this.scripts.get(message.toolCallId);
		if (!script) return;
		this.scripts.delete(message.toolCallId);
		message.nestedCalls = script.snapshot();
		if (script.usage) message.usage = message.usage ? combineUsage(message.usage, script.usage) : script.usage;
	}

	clear(): void {
		this.scripts.clear();
	}
}
