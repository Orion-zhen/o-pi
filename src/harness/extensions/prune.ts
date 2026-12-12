import type { CommandNotifications } from "../runtime/session/tool-context.ts";
import { createInitialSystemMessage, toToolDeclaration } from "@earendil-works/pi-ai";
import type {
	SessionEntry,
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import { formatPruneOutcome, type PruneNotice } from "../prune/presentation/outcome.ts";
import { applyPersistedToolPruning, PRUNE_STATE } from "../prune/prune.ts";
import { PruneService, type PruneOperation, type PruneServicePort } from "../prune/service.ts";

const COMMAND_NAME = "prune";
const COMMAND_DESCRIPTION = "Remove stale tool transactions from context.";
const COMMAND_OPERATIONS = ["force", "restore"] as const;

type PruneApi = Pick<
	ExtensionAPI,
	"appendEntry" | "getActiveTools" | "getAllTools" | "on" | "registerCommand" | "registerEntryRenderer"
>;

export interface PruneTuiModule {
	registerPruneEntryRenderer(pi: Pick<ExtensionAPI, "registerEntryRenderer">): void;
	resetPruneTuiState(): void;
	syncPruneTuiState(entries: readonly SessionEntry[]): void;
}

export type PruneTuiLoader = () => Promise<PruneTuiModule>;

export function createPruneExtension(loadTui?: PruneTuiLoader): (pi: PruneApi) => void {
	return function pruneExtension(pi: PruneApi): void {
		let tuiModule: PruneTuiModule | undefined;
		let tuiLoad: Promise<PruneTuiModule> | undefined;
		const activateTui = async (ctx: Pick<ExtensionContext, "mode" | "sessionManager">): Promise<void> => {
			if (ctx.mode !== "tui" || loadTui === undefined) return;
			tuiLoad ??= loadTui().then((module) => {
				module.registerPruneEntryRenderer(pi);
				tuiModule = module;
				return module;
			});
			const module = await tuiLoad;
			module.syncPruneTuiState(ctx.sessionManager.getBranch());
		};

		pi.on("session_start", (_event, ctx) => activateTui(ctx));
		pi.on("session_tree", (_event, ctx) => activateTui(ctx));
		pi.on("session_shutdown", () => {
			tuiModule?.resetPruneTuiState();
		});

		pi.on("context", (event, ctx) => {
			const messages = applyPersistedToolPruning(event.messages, ctx.sessionManager.getBranch());
			if (messages === event.messages) return;
			return { messages };
		});

		registerPruneCommand(pi, ctx => { if (ctx.mode === "tui") tuiModule?.syncPruneTuiState(ctx.sessionManager.getBranch()); });
	};
}

export function registerPruneCommand(pi: Omit<PruneApi, "on" | "registerEntryRenderer">, changed?: (ctx: ExtensionCommandContext) => void) {
	const command = pruneCommand(pi);
	pi.registerCommand(COMMAND_NAME, { ...command, async handler(args, ctx) { await command.handler(args, ctx); changed?.(ctx); } });
}

type PruneContext = Pick<ExtensionCommandContext, "waitForIdle" | "sessionManager" | "getSystemPrompt" | "model"> & CommandNotifications;
export function pruneCommand(pi: Pick<PruneApi, "appendEntry" | "getActiveTools" | "getAllTools">) {
	const service = new PruneService();
	return {
		name: COMMAND_NAME,
		description: COMMAND_DESCRIPTION,
		getArgumentCompletions: (argumentPrefix: string) => {
			const prefix = argumentPrefix.trim().toLowerCase();
			const completions = COMMAND_OPERATIONS.filter(operation => operation.startsWith(prefix)).map(value => ({ label: value, value }));
			return completions.length > 0 ? completions : null;
		},
		async handler(args: string, ctx: PruneContext) {
			const operation = parseOperation(args);
			if (operation === undefined) {
				ctx.ui.notify("usage: /prune [force|restore]", "error");
				return;
			}
			let notice: PruneNotice;
			try {
				notice = formatPruneOutcome(await service.execute({ operation, model: ctx.model, port: createServicePort(pi, ctx) }));
			} catch (error) {
				notice = { message: `Prune failed: ${error instanceof Error ? error.message : String(error)}`, type: "error" };
			}
			ctx.ui.notify(notice.message, notice.type);
		},
	};
}

function parseOperation(args: string): PruneOperation | undefined {
	const operation = args.trim().toLowerCase();
	if (operation.length === 0) return "prune";
	if (operation === "force" || operation === "restore") return operation;
	return undefined;
}

function createServicePort(pi: Pick<PruneApi, "appendEntry" | "getActiveTools" | "getAllTools">, ctx: PruneContext): PruneServicePort {
	return {
		waitForIdle: () => ctx.waitForIdle(),
		getMessages: () => ctx.sessionManager.buildSessionProjection().messages,
		withPreviewSystemMessage: (messages) => {
			if (messages.some((message) => message.role === "system")) return messages;
			// 旧会话在首次请求前尚未写入 system 消息。
			const active = new Set(pi.getActiveTools());
			const head = createInitialSystemMessage(ctx.getSystemPrompt(), pi.getAllTools().filter((tool) => active.has(tool.name)).map(toToolDeclaration));
			return head ? [head, ...messages] : messages;
		},
		getBranch: () => ctx.sessionManager.getBranch(),
		appendState: state => pi.appendEntry(PRUNE_STATE, state),
	};
}

export default createPruneExtension();
