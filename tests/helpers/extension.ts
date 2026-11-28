import { createEventBus, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

export type ExtensionHandler = (...args: unknown[]) => unknown;

export interface CapturedExtensionResult {
	content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
	details?: unknown;
	structuredContent?: unknown;
	isError?: boolean;
}

export interface CapturedExtensionTool {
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
	): Promise<CapturedExtensionResult>;
}

export function registerExtension<TTool = CapturedExtensionTool>(
	extension: (pi: ExtensionAPI) => void,
	api: Record<string, unknown> = {},
): { registered: TTool[]; handlers: Map<string, ExtensionHandler>; commands: Map<string, ExtensionHandler> } {
	const registered: TTool[] = [];
	const handlers = new Map<string, ExtensionHandler>();
	const commands = new Map<string, ExtensionHandler>();
	const host: Partial<ExtensionAPI> = {
		events: createEventBus(),
		getCommands: () => [],
		...api,
		registerTool(tool) {
			registered.push(tool as TTool);
		},
		registerCommand(name, options) {
			commands.set(name, options.handler as ExtensionHandler);
		},
		on: ((name: string, handler: ExtensionHandler) => {
			const previous = handlers.get(name);
			handlers.set(name, previous ? async (...args) => {
				const result = await previous(...args);
				if (name === "tool_call" && result && typeof result === "object" && "block" in result && result.block) return result;
				return await handler(...args) ?? result;
			} : handler);
		}) as ExtensionAPI["on"],
	};
	extension(host as ExtensionAPI);
	return { registered, handlers, commands };
}
