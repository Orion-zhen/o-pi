import type { EntryWriter } from "../runtime/session/contracts.ts";
import type { CommandNotifications } from "../runtime/session/tool-context.ts";
import { createInitialSystemMessage, toToolDeclaration } from "@earendil-works/pi-ai";

import { formatPruneOutcome, type PruneNotice } from "../prune/presentation/outcome.ts";
import { PRUNE_STATE } from "../prune/prune.ts";
import { PruneService, type PruneOperation, type PruneServicePort } from "../prune/service.ts";

const COMMAND_NAME = "prune";
const COMMAND_DESCRIPTION = "Remove stale tool transactions from context.";
const COMMAND_OPERATIONS = ["force", "restore"] as const;

type ToolCatalog = { getActiveTools(): string[]; getAllTools(): Parameters<typeof toToolDeclaration>[0][] };
type PruneContext = Pick<ReturnType<import("../runtime/session/bindings.ts").SessionBindings["context"]>, "waitForIdle" | "sessionManager" | "getSystemPrompt" | "model"> & CommandNotifications;
export function pruneCommand(pi: EntryWriter & ToolCatalog) {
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

function createServicePort(pi: EntryWriter & ToolCatalog, ctx: PruneContext): PruneServicePort {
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
