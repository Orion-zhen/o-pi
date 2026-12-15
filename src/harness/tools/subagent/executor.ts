import { existsSync } from "node:fs";
import { retainStoragePath } from "../../platform/storage/active.ts";
import { subagentSessionFile } from "./session-file.ts";
import { GENERAL_AGENT } from "./constants.ts";
import { prepareAgent } from "./profiles/prepare.ts";
import type { ModelUsage } from "../../observability/stats/background-usage.ts";
import type { AskSubagentApproval } from "./process/channel.ts";
import type { SubagentSession } from "./lifecycle.ts";
import type { AgentWorkspace } from "./workspace.ts";
import type {
	ObserveSubagent, ProcessRunProgress, SubagentConfig, SubagentProgressCallback, SubagentResult, SubagentRun, SubagentTask, SubagentToolResult,
} from "./types.ts";

interface ExecutorContext {
	session: SubagentSession;
	config: SubagentConfig;
	workspace: AgentWorkspace;
	askApproval: AskSubagentApproval;
	signal: AbortSignal | undefined;
	pause: AbortSignal;
	defer(run: SubagentRun): void;
	onProgress?: SubagentProgressCallback;
	observeRun: ObserveSubagent;
	onUsage(message: ModelUsage, agent: string): void;
}

export async function executeSubagent(request: SubagentTask, context: ExecutorContext, run: SubagentRun): Promise<SubagentToolResult<SubagentResult>> {
	const { workspace, onProgress, config, pause } = context;
	const { runId } = run;
	const agent = request.profile ?? GENERAL_AGENT;
	const identity = { runId, agent, task: request.task };
	let selection = run.selection;
	onProgress?.({ content: [{ type: "text", text: "Subagent pending" }], details: { ...identity, status: "pending", warnings: selection.warnings } });
	const sessionFile = subagentSessionFile(workspace.sessionStorageKey(), runId);
	const summary = await context.session.run(config.maxConcurrency, context.signal, pause, async signal => {
		if (request.profile && !selection.profile) {
			selection = await prepareAgent(request.profile, selection);
			signal.throwIfAborted();
			if (pause.aborted) return;
		}
		const cwd = await workspace.resolveCwd(request.cwd ?? ".", signal);
		signal.throwIfAborted();
		if (pause.aborted) return;
		const { warnings, ...settings } = selection;
		const onUpdate = onProgress && ((progress: ProcessRunProgress) => onProgress({
			content: [{ type: "text", text: "Subagent running" }],
			details: { ...identity, warnings, status: "running", sessionFile, ...progress },
		}));
		const checkpointId = run.kind === "resume" ? run.checkpointId : undefined;
		const observer = context.observeRun(runId, checkpointId);
		const release = retainStoragePath(sessionFile);
		try {
			return await workspace.runProcess({
				sessionFile, ...settings, task: request.task, cwd, ...(checkpointId && { checkpointId }),
				timeoutMs: config.timeoutSeconds * 1000,
			}, {
				signal, pause, onUsage: message => context.onUsage(message, agent),
				onEvent: observer.event, ...(onUpdate && { onUpdate }), askApproval: context.askApproval,
			});
		} finally { release(); observer.close(); }
	});
	const base = { ...identity, warnings: selection.warnings };
	if (!summary || "checkpointId" in summary) {
		const next: SubagentRun = summary ? { kind: "resume", runId, selection, checkpointId: summary.checkpointId } : { ...run, selection };
		context.defer(next);
		return {
			content: [{ type: "text", text: "Paused" }], isError: true,
			details: { ...base, status: "paused", ...(next.kind === "resume" && { sessionFile }), ...summary?.snapshot },
		};
	}
	const text = summary.error === undefined ? summary.output : `${summary.error}\n${truncateError(summary.stderr ?? "")}`.trim();
	return {
		content: [{ type: "text", text }], isError: summary.error !== undefined,
		details: { ...base, ...summary, status: "completed", ...(existsSync(sessionFile) && { sessionFile }) },
	};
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
