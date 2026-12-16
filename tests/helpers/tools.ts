import { workspaceRegistrar } from "../../src/harness/tools/register.ts";
import type { RepairObservation } from "../../src/harness/observability/telemetry/types.ts";

export interface CapturedResult {
	content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
	details?: unknown;
	structuredContent?: unknown;
	isError?: boolean;
}

export interface CapturedTool {
	name: string;
	parameters?: unknown;
	execute(
		toolCallId: string,
		params: unknown,
		signal: AbortSignal | undefined,
		onUpdate: unknown,
		context: unknown,
	): Promise<CapturedResult>;
}

export function captureTools<T = CapturedTool>(prepared: (event: RepairObservation) => void = () => {}) {
	const registered: T[] = [];
	function add(tool: unknown) { registered.push(tool as T); }
	return { registered, register: workspaceRegistrar(add, { registerTool() {}, prepared }) };
}
