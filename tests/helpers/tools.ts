export interface CapturedResult {
	content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
	details?: unknown;
	structuredContent?: unknown;
	isError?: boolean;
}

export interface CapturedTool {
	name: string;
	parameters?: unknown;
	renderCall?: (args: unknown, theme: unknown, context: unknown) => { render(width: number): string[] };
	renderResult?: (result: unknown, options: unknown, theme: unknown, context: unknown) => { render(width: number): string[] };
	execute(
		toolCallId: string,
		params: unknown,
		signal: AbortSignal | undefined,
		onUpdate: unknown,
		context: unknown,
	): Promise<CapturedResult>;
}

export function captureTools<T = CapturedTool>() {
	const registered: T[] = [];
	return { registered, add(tool: unknown) { registered.push(tool as T); } };
}
