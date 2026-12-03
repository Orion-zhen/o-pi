import { setTimeout as sleep } from "node:timers/promises";
import type { TokenCounterScope } from "../token-counter/count.ts";
import { loadAgentCatalog, hasWriteCapability, resolveSubagentTools } from "./agents.ts";
import { formatModelReference } from "./model.ts";
import { emptyUsage } from "./json-progress.ts";
import { exceedsTokenLimit, formatFileHandoff, formatResultForContext } from "./output.ts";
import { createForkExecutionContext } from "./session-context.ts";
import type {
	AgentDefinition,
	ExecutorContext,
	ForkExecutionContext,
	NonEmptyArray,
	ProcessRunInput,
	ProcessRunOutput,
	ProcessRunProgress,
	SubagentCompletedResult,
	SubagentConfig,
	SubagentDetails,
	SubagentMode,
	SubagentRunResult,
	SubagentRunningResult,
	SubagentTask,
	SubagentToolParams,
	SubagentToolResult,
} from "./types.ts";

export class SubagentExecutionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SubagentExecutionError";
	}
}

interface TaskSelection {
	task: SubagentTask;
	agent: AgentDefinition;
}

/** 工具与 slash command 共用的执行入口。 */
export async function executeSubagent(params: SubagentToolParams, context: ExecutorContext): Promise<SubagentToolResult> {
	context.onProgress?.({ phase: "starting", result: pendingSubagentResult(params.tasks) });
	const executed = await executeTasks(params, context);
	const result = { ...executed, isError: executed.details.results.some((item) => item.error !== undefined) };
	context.onProgress?.({ phase: "completed", result });
	return result;
}

export function pendingSubagentResult(tasks: NonEmptyArray<SubagentTask>): SubagentToolResult {
	return {
		content: [{ type: "text", text: "Subagents starting" }],
		details: { mode: resolveMode(tasks), runId: "pending", tasks: structuredClone(tasks), results: [], warnings: [] },
	};
}

async function executeTasks(params: SubagentToolParams, context: ExecutorContext): Promise<SubagentToolResult> {
	const { config, agents, warnings } = await loadAgentCatalog(context.workspace);
	const mode = resolveMode(params.tasks);
	if (mode === "parallel" && params.tasks.length > config.maxParallelTasks) {
		throw new SubagentExecutionError(`Too many parallel tasks (${params.tasks.length}). Max is ${config.maxParallelTasks}.`);
	}
	const tokenScope: TokenCounterScope = context.currentModel === undefined ? {} : {
		provider: context.currentModel.provider,
		modelId: context.currentModel.id,
		baseUrl: context.currentModel.baseUrl,
	};
	const batch = { mode, runId: createRunId() };
	const tasks = structuredClone(params.tasks);
	const details = (results: SubagentRunResult[]): SubagentDetails => ({ ...batch, tasks, results, warnings });
	const selections = mapNonEmpty(params.tasks, (task) => ({ task, agent: requireAgent(task.agent, agents) }));
	const fork = selections.some(({ agent }) => agent.fork) ? await createForkExecutionContext(context) : undefined;

	try {
		const preparedTasks = await prepareTasks(selections, fork, context, config);
		const liveResults: Array<SubagentRunResult | undefined> = [];
		const execute = async (input: ProcessRunInput, index: number) => {
			const update = (result: SubagentRunResult) => {
				liveResults[index] = result;
				emitUpdate(context, details, liveResults.filter(item => item !== undefined));
			};
			const result = await executeOne(input, index, batch, config, context, update);
			update(result);
			return result;
		};
		if (mode === "parallel") {
			emitUpdate(context, details, []);
			const results = await mapWithConcurrency(preparedTasks, config.maxConcurrency, execute);
			const success = results.filter((result) => result.error === undefined).length;
			const [first, ...remaining] = results;
			const text = remaining.length === 0
				? resultToContent(first, config, tokenScope)
				: [`Subagents: ${success}/${results.length} succeeded`, "", ...results.map((result) => `### ${result.agent}\n\n${resultToContent(result, config, tokenScope)}`)].join("\n");
			return { content: [{ type: "text", text }], details: details(results) };
		}
		return await executeChain(preparedTasks, execute, config, details, tokenScope);
	} finally {
		await fork?.dispose();
	}
}

export function resolveMode(tasks: readonly SubagentTask[]): SubagentMode {
	return tasks.some((task) => task.task.includes("{previous}")) ? "chain" : "parallel";
}

async function prepareTasks(
	selections: NonEmptyArray<TaskSelection>,
	fork: ForkExecutionContext | undefined,
	context: ExecutorContext,
	config: SubagentConfig,
): Promise<NonEmptyArray<ProcessRunInput>> {
	const registeredTools = context.allTools.map((tool) => tool.name);
	const prepare = async ({ task, agent }: TaskSelection): Promise<ProcessRunInput> => {
		const execution = agent.fork && fork ? fork : {
			contextMode: "isolated" as const,
			cwd: await context.workspace.resolveCwd(task.cwd ?? ".", context.signal),
			tools: resolveTools(agent, config, registeredTools),
			model: resolveModel(agent, config, context),
		};
		await confirmIfNeeded(agent, task.task, execution.cwd, execution.tools, config, context);
		return { agent, task: task.task, timeoutMs: (agent.timeoutSeconds ?? config.timeoutSeconds) * 1000, execution };
	};
	const [first, ...remaining] = selections;
	const prepared: NonEmptyArray<ProcessRunInput> = [await prepare(first)];
	for (const selection of remaining) prepared.push(await prepare(selection));
	return prepared;
}

async function executeOne(
	input: ProcessRunInput,
	index: number,
	batch: Pick<SubagentDetails, "mode" | "runId">,
	config: SubagentConfig,
	context: ExecutorContext,
	onProgress: (result: SubagentRunningResult) => void,
): Promise<SubagentCompletedResult> {
	const { agent, task, execution } = input;
	const { contextMode, cwd, tools, model } = execution;
	const base = {
		...batch, agent: agent.name, source: agent.source, task, contextMode, cwd, tools: [...tools],
		...(model === undefined ? {} : { model }),
	};
	const maxAttempts = (agent.retries ?? config.retries) + 1;
	let attempts = 0;
	let output: ProcessRunOutput;
	const report = (progress: ProcessRunProgress = { output: "", events: [], usage: emptyUsage(), durationMs: 0 }) =>
		onProgress({ ...base, status: "running", attempts, ...progress });
	report();
	while (true) {
		attempts += 1;
		if (attempts > 1) {
			await retryDelay(config.retryDelayMs, context.signal);
			report();
		}
		output = await context.workspace.runProcess(input, {
			signal: context.signal,
			onUpdate: report,
			onUsage: message => context.onUsage(message, agent.name),
		});
		if (!shouldRetry(output, attempts, maxAttempts, tools, config)) break;
	}
	const { outcome, wrote, ...summary } = output;
	const result = {
		...base, ...summary, status: "completed" as const, attempts,
		...(outcome.kind === "failed" && { error: outcome.message }),
	};
	return { ...result, outputFile: await context.workspace.writeAgentResult(result, index) };
}

async function executeChain(
	preparedTasks: NonEmptyArray<ProcessRunInput>,
	execute: (input: ProcessRunInput, index: number) => Promise<SubagentCompletedResult>,
	config: SubagentConfig,
	details: (results: SubagentRunResult[]) => SubagentDetails,
	tokenScope: TokenCounterScope,
): Promise<SubagentToolResult> {
	const results: SubagentCompletedResult[] = [];
	let previous = "";
	for (const [index, prepared] of preparedTasks.entries()) {
		const task = prepared.task.replace(/\{previous\}/g, previous);
		const persisted = await execute({ ...prepared, task }, index);
		results.push(persisted);
		if (persisted.error !== undefined) {
			return {
				content: [{ type: "text", text: `Chain stopped at step ${index + 1} (${persisted.agent}): ${persisted.error}` }],
				details: details(results),
			};
		}
		previous = exceedsTokenLimit(persisted.output, Math.min(config.maxInlineOutputTokens, config.maxHandoffTokens), tokenScope)
			? formatFileHandoff(persisted)
			: persisted.output;
	}
	const last = results[results.length - 1] as SubagentCompletedResult;
	return { content: [{ type: "text", text: resultToContent(last, config, tokenScope) }], details: details(results) };
}

function resolveTools(agent: AgentDefinition, config: SubagentConfig, registeredTools: string[]): string[] {
	const tools = resolveSubagentTools(agent, config, registeredTools);
	if (tools.length === 0) {
		throw new SubagentExecutionError(`Agent "${agent.name}" has no usable tools after intersecting configured tools with registered tools.`);
	}
	return tools;
}

function resolveModel(agent: AgentDefinition, config: SubagentConfig, context: ExecutorContext): string | undefined {
	return config.agentOverrides[agent.name]?.model ?? agent.model ?? config.defaultModel ?? formatModelReference(context.currentModel);
}

function requireAgent(name: string, agents: AgentDefinition[]): AgentDefinition {
	const agent = agents.find((candidate) => candidate.name === name);
	if (agent !== undefined) return agent;
	const available = agents.length === 0 ? "none" : agents.map((candidate) => `${candidate.name} (${candidate.source})`).join(", ");
	throw new SubagentExecutionError(`Unknown agent "${name}". Available agents: ${available}.`);
}

async function confirmIfNeeded(
	agent: AgentDefinition,
	task: string,
	cwd: string,
	tools: string[],
	config: SubagentConfig,
	context: ExecutorContext,
): Promise<void> {
	if (agent.source === "user" && agent.autoConfirm === true) return;
	if (!config.confirmWriteAgents || !hasWriteCapability(tools)) return;
	if (context.confirmWrite === undefined) throw new SubagentExecutionError(`Agent "${agent.name}" needs write-capable tools but confirmation UI is unavailable.`);
	const approved = await context.confirmWrite(
		"Run write-capable subagent?",
		[`Agent: ${agent.name}`, `Source: ${agent.source} (${agent.filePath})`, `cwd: ${cwd}`, `Tools: ${tools.join(", ")}`, "", task].join("\n"),
	);
	if (!approved) throw new SubagentExecutionError(`Canceled write-capable agent: ${agent.name}`);
}

function shouldRetry(
	output: ProcessRunOutput,
	attempt: number,
	maxAttempts: number,
	tools: string[],
	config: SubagentConfig,
): boolean {
	if (output.outcome.kind === "success" || attempt >= maxAttempts || output.wrote || hasWriteCapability(tools)) return false;
	return output.outcome.reason === "timeout" && config.retryOnTimeout
		|| output.outcome.reason === "empty" && config.retryOnEmptyOutput;
}

async function retryDelay(ms: number, signal: AbortSignal): Promise<void> {
	if (signal.aborted) throw new SubagentExecutionError("subagent aborted");
	if (ms === 0) return;
	try {
		await sleep(ms, undefined, { signal });
	} catch (error) {
		if (signal.aborted) throw new SubagentExecutionError("subagent aborted");
		throw error;
	}
}

function resultToContent(result: SubagentCompletedResult, config: SubagentConfig, tokenScope: TokenCounterScope): string {
	if (result.error !== undefined) return `${result.error}\n${truncateError(result.stderr ?? "")}`.trim();
	return formatResultForContext(result, config.maxInlineOutputTokens, tokenScope);
}

function emitUpdate(context: ExecutorContext, makeDetails: (results: SubagentRunResult[]) => SubagentDetails, results: SubagentRunResult[]): void {
	context.onProgress?.({ phase: "running", result: {
		content: [{ type: "text", text: `Subagents ${results.length} updated` }], details: makeDetails(results),
	} });
}

function mapNonEmpty<T, R>(items: NonEmptyArray<T>, map: (item: T) => R): NonEmptyArray<R> {
	return [map(items[0]), ...items.slice(1).map(map)];
}

async function mapWithConcurrency<T, R>(
	items: NonEmptyArray<T>,
	concurrency: number,
	fn: (item: T, index: number) => Promise<R>,
): Promise<NonEmptyArray<R>> {
	const results: R[] = new Array(items.length);
	let next = 0;
	let failed = false;
	let failure: unknown;
	const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
		while (!failed) {
			const index = next++;
			if (index >= items.length) return;
			try {
				results[index] = await fn(items[index] as T, index);
			} catch (error) {
				failed = true;
				failure = error;
			}
		}
	});
	await Promise.all(workers);
	if (failed) throw failure;
	return results as NonEmptyArray<R>;
}

function createRunId(): string {
	const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "");
	const suffix = Math.random().toString(36).slice(2, 8);
	return `${stamp}-${suffix}`;
}

function truncateError(text: string): string {
	const trimmed = text.trim();
	return trimmed.length <= 4000 ? trimmed : `${trimmed.slice(0, 4000)}\n[stderr truncated]`;
}
