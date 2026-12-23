import type { Api, Model, ModelThinkingLevel, Usage } from "@earendil-works/pi-ai";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ObservedChildEvent } from "./process/protocol.ts";
import { ModelThinkingLevelSchema } from "@earendil-works/pi-ai/providers/model-schema";
import { arr, bool, lit, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { CODEX_SPEEDS } from "../../models/codex-speed/types.ts";

const runId = str({ pattern: "^[\\w-]+$" });
const selection = obj({
	model: opt(str()), thinkingLevel: ModelThinkingLevelSchema, codexSpeed: oneOf([...CODEX_SPEEDS, null]),
	tools: arr(str()), warnings: arr(str()), profile: opt(obj({ body: str(), projectContext: bool() })),
});
export const subagentRun = union([
	obj({ kind: lit("queued"), runId, selection }),
	obj({ kind: lit("resume"), runId, selection, checkpointId: str({ minLength: 1 }) }),
]);
export type SubagentRun = Static<typeof subagentRun>;
export type SubagentSelection = SubagentRun["selection"];

export type ParentModel = Model<Api>;

export interface SubagentConfig {
	defaultModel?: string;
	defaultThinkingLevel?: ModelThinkingLevel;
	maxConcurrency: number;
	timeoutSeconds: number;
}

export interface SubagentTask {
	profile?: string;
	task: string;
	cwd?: string;
}

interface RunIdentity {
	runId: string;
	agent: string;
	task: string;
	warnings: string[];
}

export interface ProcessRunProgress {
	durationMs: number;
	model?: string;
	thinkingLevel?: ModelThinkingLevel;
	currentTool?: string;
}

interface ProcessSnapshot extends ProcessRunProgress {
	output: string;
	usage: Pick<Usage, "input" | "output">;
}

export interface ProcessRunOutput extends ProcessSnapshot {
	exitCode: number;
	stderr?: string;
	stopReason?: string;
	error?: string;
}

export type ProcessRunResult = ProcessRunOutput | { checkpointId: string; snapshot: ProcessSnapshot } | undefined;

interface SubagentRunningResult extends RunIdentity, ProcessRunProgress {
	status: "running";
	sessionFile: string;
}

interface SubagentCompletedResult extends RunIdentity, ProcessRunOutput {
	status: "completed";
	sessionFile?: string;
}

type SubagentPausedResult = RunIdentity & { status: "paused" } & ({ sessionFile?: string } | (ProcessSnapshot & { sessionFile: string }));
export type SubagentResult = SubagentCompletedResult | SubagentPausedResult;
type SubagentProgress = (RunIdentity & { status: "pending" }) | SubagentRunningResult;
export type SubagentDetails = SubagentProgress | SubagentResult;

export interface SubagentToolResult<D extends SubagentDetails = SubagentDetails> extends AgentToolResult<D> {
	content: [{ type: "text"; text: string }];
}

export type SubagentProgressCallback = (snapshot: SubagentToolResult<SubagentProgress>) => void;
export type ObserveSubagent = (runId: string, checkpointId?: string) => { event(event: ObservedChildEvent): void; close(): void };

export interface ProcessRunInput extends Omit<SubagentSelection, "warnings"> {
	sessionFile: string;
	checkpointId?: string;
	task: string;
	timeoutMs: number;
	cwd: string;
}
