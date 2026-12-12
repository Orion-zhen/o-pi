import { existsSync } from "node:fs";
import { retainStoragePath } from "../../platform/storage/active.ts";
import { subagentSessionFile } from "./session-file.ts";
import { GENERAL_AGENT } from "./constants.ts";
import { loadSubagentConfig } from "./config.ts";
import { prepareAgent, type AgentSelectionContext } from "./profiles/prepare.ts";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { CodexSpeed } from "../../models/codex-speed/types.ts";
import type { ModelUsage } from "../../observability/stats/background-usage.ts";
import type { AskSubagentApproval } from "./process/channel.ts";
import type { SubagentSession } from "./lifecycle.ts";
import type { AgentWorkspace } from "./workspace.ts";
import type {
	ObserveSubagent, ProcessRunOutput, ProcessRunProgress, SubagentCompletedResult, SubagentProgressCallback, SubagentTask, SubagentToolResult,
} from "./types.ts";

interface ExecutorContext extends AgentSelectionContext {
	session: SubagentSession;
	workspace: AgentWorkspace;
	currentThinkingLevel: ModelThinkingLevel;
	codexSpeed: CodexSpeed | null;
	askApproval?: AskSubagentApproval;
	signal: AbortSignal | undefined;
	onProgress?: SubagentProgressCallback;
	observeRun?: ObserveSubagent;
	onUsage(message: ModelUsage, agent: string): void;
}

export async function executeSubagent(request: SubagentTask, context: ExecutorContext, runId: string): Promise<SubagentToolResult<SubagentCompletedResult>> {
	const { workspace, onProgress } = context;
	const agent = request.profile ?? GENERAL_AGENT;
	const identity = { runId, agent, task: request.task };
	onProgress?.({ content: [{ type: "text", text: "Subagent pending" }], details: { ...identity, status: "pending", warnings: [] } });
	const config = await loadSubagentConfig();
	return context.session.run(config.maxConcurrency, context.signal, async signal => {
		const { agent: preset, tools, model, warnings } = await prepareAgent(request.profile, config, context);
		const cwd = await workspace.resolveCwd(request.cwd ?? ".", signal);
		signal.throwIfAborted();
		const sessionFile = subagentSessionFile(workspace.sessionStorageKey(), runId);
		const base = { ...identity, warnings };
		const onUpdate = onProgress && ((progress: ProcessRunProgress) => onProgress({
			content: [{ type: "text", text: "Subagent running" }],
			details: { ...base, status: "running", sessionFile, ...progress },
		}));
		const observer = context.observeRun?.(runId);
		const release = retainStoragePath(sessionFile);
		let summary: ProcessRunOutput;
		try {
			onUpdate?.({ durationMs: 0 });
			summary = await workspace.runProcess({
				sessionFile, agent: preset, task: request.task, model, tools, cwd, codexSpeed: context.codexSpeed,
				thinkingLevel: config.defaultThinkingLevel ?? context.currentThinkingLevel,
				timeoutMs: config.timeoutSeconds * 1000,
			}, {
				signal, onUsage: message => context.onUsage(message, agent),
				...(onUpdate && { onUpdate }), ...(observer && { onEvent: observer.event }),
				...(context.askApproval && { askApproval: context.askApproval }),
			});
		} finally { release(); observer?.close(); }
		const details: SubagentCompletedResult = { ...base, ...summary, status: "completed",
			...(existsSync(sessionFile) && { sessionFile }) };
		const text = details.error === undefined
			? details.output
			: `${details.error}\n${truncateError(details.stderr ?? "")}`.trim();
		return { content: [{ type: "text", text }], details, isError: details.error !== undefined };
	});
}

export function createRunId(): string {
	const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "");
	const suffix = Math.random().toString(36).slice(2, 8);
	return `${stamp}-${suffix}`;
}

function truncateError(text: string): string {
	const trimmed = text.trim();
	return trimmed.length <= 4000 ? trimmed : `${trimmed.slice(0, 4000)}\n[stderr truncated]`;
}
