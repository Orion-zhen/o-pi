import { createSessionEvents } from "../../src/harness/runtime/events.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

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
	const listeners = new Map<string, Set<ExtensionHandler>>();
	const commands = new Map<string, ExtensionHandler>();
	const host: Partial<ExtensionAPI> = {
		events: createSessionEvents(),
		getCommands: () => [],
		...api,
		registerTool(tool) {
			registered.push(tool as TTool);
		},
		registerCommand(name, options) {
			commands.set(name, options.handler as ExtensionHandler);
		},
		on: ((name: string, handler: ExtensionHandler) => {
			const group = listeners.get(name) ?? new Set<ExtensionHandler>();
			listeners.set(name, group);
			const sync = () => {
				if (!group.size) handlers.delete(name);
				else handlers.set(name, [...group].reduce((previous, next) => async (...args) => {
					const result = await previous(...args);
					if (name === "tool_call" && result && typeof result === "object" && "block" in result && result.block) return result;
					return await next(...args) ?? result;
				}));
			};
			const listener: ExtensionHandler = (...args) => handler(...args);
			group.add(listener);
			sync();
			return () => { group.delete(listener); sync(); };
		}) as ExtensionAPI["on"],
	};
	extension(host as ExtensionAPI);
	return { registered, handlers, commands };
}
