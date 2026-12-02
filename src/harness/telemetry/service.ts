import type {
	AgentToolResult, ExtensionAPI, MessageEndEvent, SessionStartEvent, ToolExecutionEndEvent,
	ToolExecutionStartEvent, ToolResultEvent, TurnStartEvent,
} from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import type { RepairObservation } from "../tool-repair/types.ts";
import type { WorkspaceSite } from "../workspace/site.ts";
import { attachTelemetryService } from "./pi-adapter.ts";
import { isRecord, lineCount, mergeFacts, safeProject } from "./projection.ts";
import { TelemetryRun, type PendingCall, type Projectors, type ReadRevision } from "./run.ts";
import type { CallRecord, Fields, TelemetryRecord } from "./types.ts";

export type TelemetryPi = Pick<ExtensionAPI, "getThinkingLevel" | "on">;

export interface TelemetrySessionContext {
	cwd: string;
	sessionId: string;
	notify: (message: string) => void;
}

export interface TelemetryTurnContext {
	model?: { provider: string; id: string };
}

type TelemetryExecutionEndEvent = Omit<ToolExecutionEndEvent, "result"> & { result: AgentToolResult<unknown> };

export interface TelemetryServiceSnapshot {
	run_id?: string;
	session_id?: string;
	enabled: boolean;
	pending_calls: number;
	records: TelemetryRecord[];
}

export function registerTelemetry(pi: TelemetryPi, workspace: { site: Pick<WorkspaceSite, "cwd">; gitRevision: ReadRevision }): TelemetryService {
	const service = new TelemetryService(pi, workspace.gitRevision);
	attachTelemetryService(pi, service, workspace.site.cwd);
	return service;
}

export class TelemetryService {
	readonly #tools = new Map<string, Projectors>();
	#run?: TelemetryRun;

	constructor(private readonly pi: Pick<TelemetryPi, "getThinkingLevel">, private readonly readRevision: ReadRevision) {}

	registerTool(name: string, projectors: Projectors): void {
		this.#tools.set(name, projectors);
	}

	snapshot(): TelemetryServiceSnapshot {
		const run = this.#run;
		if (!run) return { enabled: false, pending_calls: 0, records: [] };
		return {
			run_id: run.header.run_id, session_id: run.header.session_id, enabled: run.enabled,
			pending_calls: run.pending.size, records: run.enabled ? structuredClone([run.header, ...run.calls]) : [],
		};
	}

	onSessionStart(event: SessionStartEvent, context: TelemetrySessionContext): void {
		void this.#run?.close();
		const run = new TelemetryRun({
			type: "run", run_id: randomUUID(), at: new Date().toISOString(),
			session_id: context.sessionId, reason: event.reason, cwd: context.cwd,
		}, this.readRevision, () => {
			if (this.#run === run) context.notify("Telemetry disabled for this run after a write failure.");
		});
		this.#run = run;
	}

	onTurnStart(event: TurnStartEvent, context: TelemetryTurnContext): void {
		const run = this.#run;
		if (!run?.collecting) return;
		run.turn = {
			turn_index: event.turnIndex, thinking: this.pi.getThinkingLevel(),
			...(context.model && { selected_model: context.model }),
		};
	}

	onMessageEnd({ message }: MessageEndEvent): void {
		const run = this.#run;
		if (!run?.collecting || message.role !== "assistant") return;
		if (run.turn) {
			run.turn.model = { provider: message.provider, id: message.model };
			if (message.thinkingLevel !== undefined) run.turn.thinking = message.thinkingLevel;
		}
		const calls = message.content.filter((part) => part.type === "toolCall");
		if (calls.length === 0) return;
		const id = randomUUID();
		for (const [index, call] of calls.entries()) run.batches.set(call.id, { id, size: calls.length, index });
	}

	onToolExecutionStart(event: ToolExecutionStartEvent): void {
		const run = this.#run;
		if (!run?.collecting) return;
		const batch = run.batches.get(event.toolCallId);
		run.batches.delete(event.toolCallId);
		const pending: PendingCall = {
			metadata: {
				call_id: event.toolCallId, tool: event.toolName, call_index: run.nextCallIndex++, started_at: new Date().toISOString(),
				...(event.parentToolCallId === undefined ? {} : { parent_call_id: event.parentToolCallId }),
				...run.turn, ...(batch && { batch }),
			},
			rawArgs: event.args, projectors: this.#tools.get(event.toolName),
		};
		run.pending.set(event.toolCallId, pending);
		run.pendingByArgs.set(event.args, pending);
	}

	prepared(observation: RepairObservation): void {
		const run = this.#run;
		if (!run?.collecting) return;
		const call = run.pendingByArgs.get(observation.rawArgs);
		if (!call || call.metadata.tool !== observation.toolName) {
			throw new Error(`Telemetry repair observation does not match pending call: ${observation.toolName}`);
		}
		run.pendingByArgs.delete(observation.rawArgs);
		call.repair = {
			status: observation.status, operations: [...new Set(observation.operations)],
			...(observation.fanout && { fanout: { ...observation.fanout } }),
		};
	}

	onToolResult(event: ToolResultEvent): void {
		const run = this.#run;
		if (!run?.collecting) return;
		const call = run.pendingCall(event.toolCallId, event.toolName);
		const { input, result } = call.projectors ?? {};
		if (input) call.inputFacts = safeProject("input", () => input(event.input));
		if (result && hasProjectableDetails(event)) call.resultFacts = safeProject("result", () => result(event.details));
	}

	onToolExecutionEnd(event: TelemetryExecutionEndEvent): void {
		const run = this.#run;
		if (!run?.collecting) return;
		const call = run.pendingCall(event.toolCallId, event.toolName);
		run.pending.delete(event.toolCallId);
		if (run.pendingByArgs.get(call.rawArgs) === call) run.pendingByArgs.delete(call.rawArgs);
		if (!event.isError && call.projectors?.input && !call.inputFacts) {
			throw new Error(`Telemetry input was not prepared before completion: ${event.toolName}`);
		}
		if (!event.isError && call.projectors?.result && !call.resultFacts) {
			throw new Error(`Telemetry result was not observed before completion: ${event.toolName}`);
		}
		const facts = mergeFacts(call.inputFacts, call.resultFacts);
		const ended = new Date().toISOString();
		const status = classify(event.isError, facts.fields);
		const errorCode = facts.fields?.error_code;
		const output = outputFacts(event.result);
		run.append({
			type: "call", run_id: run.header.run_id, at: ended, ended_at: ended, ...call.metadata,
			...(event.durationMs === undefined ? {} : { duration_ms: event.durationMs }),
			status, ...(status === "error" && { error: typeof errorCode === "string" ? { code: errorCode } : {} }),
			output_chars: output.chars, output_lines: output.lines,
			...((output.truncated || facts.fields?.truncated === true) && { truncated: true }),
			...(call.repair && { repair: call.repair }), ...facts,
		});
	}

	async onSessionShutdown(): Promise<void> { await this.#run?.close(); }
}

function hasProjectableDetails(event: ToolResultEvent): boolean {
	if (event.details === undefined) return false;
	return !(event.isError && isRecord(event.details) && Object.keys(event.details).length === 0);
}

function classify(isError: boolean, fields: Fields | undefined): CallRecord["status"] {
	const status = fields?.status;
	return isError || status === "error" || status === "failed" || status === "timed_out" || typeof fields?.error_code === "string"
		? "error" : "success";
}

function outputFacts(result: AgentToolResult<unknown>) {
	let chars = 0;
	let lines = 0;
	for (const part of result.content) {
		if (part.type !== "text") continue;
		chars += part.text.length;
		lines += lineCount(part.text);
	}
	return { chars, lines, truncated: detectsTruncation(result.details) };
}

function detectsTruncation(value: unknown): boolean {
	if (!isRecord(value)) return false;
	if (value.truncated === true || value.output_state === "truncated" || value.output_state === "capture_truncated") return true;
	return isRecord(value.truncation) && value.truncation.truncated === true;
}
