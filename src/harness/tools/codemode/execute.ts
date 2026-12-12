import type { AgentToolCallOutcome, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { TextContent, Usage } from "@earendil-works/pi-ai";
import {
	type CodemodeResult,
	CodemodeSandbox,
	type CodemodeTool,
	loadQuickJSWasm,
	parseCodemodeSource,
	renderToolSample,
} from "@earendil-works/pi-codemode";
import { DISCOVERY_GLOBALS, type DiscoveryCatalog, type DiscoveryNamespace, discover } from "@earendil-works/pi-codemode/discovery";
import { getCodemodeWorkerSpecifier, getQuickJSWasmPath } from "./resources.ts";
import type { ScriptTool, ScriptContext } from "./tool.ts";
import type { SessionEntry } from "../../session/history/types.ts";
import { truncateText } from "../../platform/text/truncate.ts";
import { combineUsage } from "../../models/requests/usage.ts";
import { createModelGlobals } from "./models.ts";
import { formatOutput, joinAdjacentText, formatError, saveImages, truncateOutput, valueText } from "./output.ts";
import {
	CODEMODE_STORE_ENTRY_TYPE,
	type CodemodeNestedCall,
	type CodemodeStoreEntryData,
	type CodemodeToolDetails,
	type CodemodeToolInput,
	type CodemodeToolOptions,
	toCodemodeDeclaration,
} from "./tool.ts";

const ARGS_PREVIEW_CHARS = 200;
const ERROR_PREVIEW_CHARS = 500;
// 限制单个 VM 的堆，并限制所有会话共用的 worker 数量。
const CODEMODE_MEMORY_LIMIT_BYTES = 256 * 1024 * 1024;

const DEFAULT_MAX_CODEMODE_WORKERS = 2;

function maxCodemodeWorkers(): number {
	const value = Number(process.env.PI_CODEMODE_MAX_WORKERS);
	return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_CODEMODE_WORKERS;
}

const CODEMODE_WORKER_WAIT_MS = 60_000;
let activeCodemodeWorkers = 0;

const codemodeWorkerWaiters: (() => void)[] = [];

function reserveCodemodeWorker(
	signal: AbortSignal | undefined,
	timeoutMs: number,
): Promise<"reserved" | "aborted" | "timeout"> {
	if (signal?.aborted) return Promise.resolve("aborted");
	return new Promise((resolve) => {
		const settle = (outcome: "reserved" | "aborted" | "timeout") => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			const index = codemodeWorkerWaiters.indexOf(grant);
			if (index >= 0) codemodeWorkerWaiters.splice(index, 1);
			resolve(outcome);
		};
		const grant = () => settle("reserved");
		const onAbort = () => settle("aborted");
		const timer = setTimeout(() => settle("timeout"), timeoutMs);
		codemodeWorkerWaiters.push(grant);
		signal?.addEventListener("abort", onAbort, { once: true });
		admitCodemodeWorkers();
	});
}

function admitCodemodeWorkers(): void {
	while (codemodeWorkerWaiters.length > 0 && activeCodemodeWorkers < maxCodemodeWorkers()) {
		activeCodemodeWorkers++;
		codemodeWorkerWaiters.shift()?.();
	}
}

function releaseCodemodeWorker(): void {
	activeCodemodeWorkers--;
	admitCodemodeWorkers();
}

function previewArgs(args: unknown): string {
	if (args === undefined) return "";
	try {
		return truncateText(JSON.stringify(args) ?? "", ARGS_PREVIEW_CHARS);
	} catch {
		return "";
	}
}

function textOf(result: AgentToolResult<unknown>): string {
	return (result.content ?? [])
		.filter((block): block is TextContent => block.type === "text")
		.map((block) => block.text)
		.join("\n");
}

function isStoreEntryData(data: unknown): data is CodemodeStoreEntryData {
	if (typeof data !== "object" || data === null) return false;
	const { set, delete: deleted } = data as Partial<CodemodeStoreEntryData>;
	return (
		typeof set === "object" &&
		set !== null &&
		Array.isArray(deleted) &&
		deleted.every((key: unknown) => typeof key === "string")
	);
}

export function readCodemodeStore(branch: readonly SessionEntry[]): Record<string, unknown> {
	const store = new Map<string, unknown>();
	for (const entry of branch) {
		if (entry.type !== "custom" || entry.customType !== CODEMODE_STORE_ENTRY_TYPE || !isStoreEntryData(entry.data)) {
			continue;
		}
		for (const key of entry.data.delete) store.delete(key);
		for (const [key, value] of Object.entries(entry.data.set)) store.set(key, value);
	}
	return Object.fromEntries(store);
}

const DEFAULT_MAX_OUTPUT_TOKENS = 10_000;

function toScriptValue(tool: ScriptTool, outcome: AgentToolCallOutcome): unknown {
	const { result } = outcome;
	if (tool.outputSchema && result.structuredContent !== undefined) return result.structuredContent;
	const text = textOf(result);
	if (outcome.isError) throw new Error(text || `Tool "${tool.name}" failed`);
	return text;
}

export async function executeCodemode(
	toolCallId: string,
	input: CodemodeToolInput,
	signal: AbortSignal | undefined,
	onUpdate: ((result: AgentToolResult<CodemodeToolDetails>) => void) | undefined,
	ctx: ScriptContext,
	options: CodemodeToolOptions,
): Promise<AgentToolResult<CodemodeToolDetails>> {
	const startedAt = performance.now();
	const { code, options: sourceOptions } = parseCodemodeSource(input.code);
	const calls: CodemodeNestedCall[] = [];

	let modelUsage: Usage | undefined;

	let generatedImages = 0;
	const addGeneratedImages = (count: number) => {
		generatedImages += count;
	};
	const addModelUsage = (usage: Usage) => {
		modelUsage = modelUsage ? combineUsage(modelUsage, usage) : usage;
	};

	const snapshot = (): CodemodeToolDetails => ({ calls: calls.map((call) => ({ ...call })) });
	const publish = () => onUpdate?.({ content: [], details: snapshot() });

	publish();

	const callable = ctx.tools;

	const guidelines = options.getToolGuidelines();
	const sandboxTools: CodemodeTool[] = callable.map((tool) => ({
		name: tool.name,
		description: renderToolSample(toCodemodeDeclaration(tool, guidelines.get(tool.name))),
		execute: async (args, { signal: callSignal }) => {
			const record: CodemodeNestedCall = {
				id: `${toolCallId}/?`,
				name: tool.name,
				args: previewArgs(args),
				status: "running",
			};
			calls.push(record);
			publish();
			const callStartedAt = performance.now();

			const outcome = await ctx.executeTool(tool.name, args, { signal: callSignal });
			record.id = outcome.toolCall.id;
			record.durationMs = performance.now() - callStartedAt;
			if (outcome.isError) {
				record.status = callSignal.aborted ? "cancelled" : "error";
				record.error = truncateText(textOf(outcome.result) || `Tool "${tool.name}" failed`, ERROR_PREVIEW_CHARS);
			} else {
				record.status = "ok";
			}
			publish();
			return toScriptValue(tool, outcome);
		},
	}));

	const deadline = sourceOptions.timeoutMs ?? Number.POSITIVE_INFINITY;
	const waitStartedAt = performance.now();
	const admission = await reserveCodemodeWorker(signal, Math.min(deadline, CODEMODE_WORKER_WAIT_MS));
	const waitedMs = performance.now() - waitStartedAt;
	if (admission !== "reserved") {
		const waited = ((performance.now() - startedAt) / 1000).toFixed(1);
		const reason = signal?.reason;
		const error =
			admission === "aborted"
				? `Script aborted: ${reason instanceof Error ? reason.message : "Execution aborted"}`
				: deadline <= CODEMODE_WORKER_WAIT_MS
					? `Script timed out: Execution timed out after ${deadline} ms while waiting for a free codemode worker`
					: `No codemode worker became free within ${CODEMODE_WORKER_WAIT_MS / 1000} seconds. All ${maxCodemodeWorkers()} workers, shared by every session in this process, are held by other scripts. Retry after they finish.`;
		return {
			content: [
				{ type: "text", text: `Script failed\nWall time ${waited} seconds\nOutput:\n` },
				{ type: "text", text: `Script error:\n${error}\n\nThe script did not start.` },
			],
			details: snapshot(),
			isError: true,
		};
	}

	let reserved = true;

	let sandbox: CodemodeSandbox | undefined;
	let result: CodemodeResult;
	try {
		const workerUrl = getCodemodeWorkerSpecifier();
		sandbox = new CodemodeSandbox({
			tools: sandboxTools,
			globals: [
				...createDiscoveryGlobals(callable, options),
				...createModelGlobals(ctx.modelRegistry, toolCallId, ctx.sessionManager.getSessionId(), calls, publish, addModelUsage, addGeneratedImages),
			],
			timeoutMs: Math.max(1, Math.round(deadline - waitedMs)),
			memoryLimitBytes: CODEMODE_MEMORY_LIMIT_BYTES,
			wasm: loadQuickJSWasm(getQuickJSWasmPath()),
			...(workerUrl && { workerUrl }),
			acquireWorker: () => {
				if (!reserved) throw new Error("The script already settled");

				// worker 实际退出时才归还名额。
				reserved = false;
				return releaseCodemodeWorker;
			},
		});
		const store = readCodemodeStore(ctx.sessionManager.getBranch());
		result = await sandbox.execute(code, { ...(signal && { signal }), store });
	} finally {
		await sandbox?.close();
		if (reserved) {
			reserved = false;
			releaseCodemodeWorker();
		}
	}

	for (const call of calls) {
		if (call.status === "running") call.status = "cancelled";
	}

	const scriptOutput = [...result.output];
	if (result.ok) {
		const { set, delete: deleted } = result.storeWrites;
		if (Object.keys(set).length > 0 || deleted.length > 0) {
			options.appendEntry(CODEMODE_STORE_ENTRY_TYPE, { set, delete: deleted });
		}

		if (result.value !== undefined) scriptOutput.push({ type: "text", text: valueText(result.value) });
	}
	const items = formatOutput(scriptOutput);
	if (!result.ok) items.push({ type: "text", text: `Script error:\n${formatError(result, calls)}` });
	if (generatedImages > 0 && !items.some((item) => item.type === "image")) {
		items.push({
			type: "text",
			text: `Note: models.generateImages() returned ${generatedImages} image${generatedImages === 1 ? "" : "s"} that the script did not show. Show each image block of result.output with image(block).`,
		});
	}

	const truncated = await truncateOutput(
		joinAdjacentText(items),
		sourceOptions.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
	);

	const output = joinAdjacentText(await saveImages(truncated.items));
	const wallTime = ((performance.now() - startedAt) / 1000).toFixed(1);
	const header = `${result.ok ? "Script completed" : "Script failed"}\nWall time ${wallTime} seconds\nOutput:\n`;
	const details = snapshot();
	if (truncated.fullOutputPath) details.fullOutputPath = truncated.fullOutputPath;
	return {
		content: [{ type: "text", text: header }, ...output],
		details,
		...(modelUsage ? { usage: modelUsage } : {}),
		...(result.ok ? {} : { isError: true }),
	};
}

function createDiscoveryGlobals(tools: readonly ScriptTool[], options: CodemodeToolOptions): CodemodeTool[] {
	let catalog: DiscoveryCatalog | undefined;
	const buildCatalog = (): DiscoveryCatalog => {
		const guidelines = options.getToolGuidelines();
		const namespaces = new Map<string, DiscoveryNamespace>();
		const catalogTools = tools.map((tool) => {
			const namespace = options.getToolNamespace(tool.name);
			if (namespace && !namespaces.has(namespace.name)) namespaces.set(namespace.name, namespace);
			return { ...toCodemodeDeclaration(tool, guidelines.get(tool.name)), ...(namespace && { namespace: namespace.name }) };
		});
		return { tools: catalogTools, namespaces: [...namespaces.values()] };
	};
	return DISCOVERY_GLOBALS.map((name) => ({
		name,
		spread: true,
		execute: (args) => {
			catalog ??= buildCatalog();
			return discover(catalog, name, args as unknown[]);
		},
	}));
}
