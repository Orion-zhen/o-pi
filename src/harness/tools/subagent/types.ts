import type { Api, Model, ModelThinkingLevel, Usage } from "@earendil-works/pi-ai";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ChildEvent } from "./process/protocol.ts";
import type { CodexSpeed } from "../../models/codex-speed/types.ts";

export type ParentModel = Model<Api>;

export interface SubagentConfig {
	defaultModel?: string;
	defaultThinkingLevel?: ModelThinkingLevel;
	maxConcurrency: number;
	timeoutSeconds: number;
}

export interface AgentDefinition {
	name: string;
	description: string;
	model?: string;
	tools: string[];
	filePath: string;
}

export interface AgentDiscovery {
	agents: AgentDefinition[];
	warnings: string[];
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

export interface ProcessRunOutput extends ProcessRunProgress {
	exitCode: number;
	output: string;
	stderr?: string;
	stopReason?: string;
	error?: string;
	usage: Pick<Usage, "input" | "output">;
}

interface SubagentRunningResult extends RunIdentity, ProcessRunProgress {
	status: "running";
	sessionFile: string;
}

export interface SubagentCompletedResult extends RunIdentity, ProcessRunOutput {
	status: "completed";
	sessionFile?: string;
}

export type SubagentDetails = (RunIdentity & { status: "pending" }) | SubagentRunningResult | SubagentCompletedResult;

export interface SubagentToolResult<D extends SubagentDetails = SubagentDetails> extends AgentToolResult<D> {
	content: [{ type: "text"; text: string }];
}

export type SubagentProgressCallback = (snapshot: SubagentToolResult<Exclude<SubagentDetails, SubagentCompletedResult>>) => void;
export type ObserveSubagent = (runId: string) => { event(event: ChildEvent): void; close(): void };

export interface ProcessRunInput {
	sessionFile: string;
	agent: AgentDefinition | undefined;
	thinkingLevel: ModelThinkingLevel;
	codexSpeed: CodexSpeed | null;
	task: string;
	timeoutMs: number;
	cwd: string;
	model: string | undefined;
	tools: string[];
}
