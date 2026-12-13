import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { createInitialSystemMessage, toToolDeclaration } from "@earendil-works/pi-ai";
import pLimit from "p-limit";
import type { CommandNotifications, ToolContext } from "../../session/tools/context.ts";
import type { WorkspaceSession } from "../../session/workspace-session.ts";
import { previewPruneCost, type PruneCostPreview } from "./cost.ts";
import {
	findCompletedToolCallIds, findRestorablePruneState, hiddenToolCallIds, newlyHiddenToolCallIds,
	PRUNE_STATE, pruneToolTransactions, type PruneState,
} from "./state.ts";

type PruneSession = Pick<WorkspaceSession, "appendEntry" | "waitForIdle" | "systemPrompt"> & {
	sessionManager: Pick<ToolContext["sessionManager"], "getBranch" | "buildSessionProjection">;
	loadout: {
		getActiveToolNames(): string[];
		getAllTools(): Parameters<typeof toToolDeclaration>[0][];
	};
};

export function pruneCommand(session: PruneSession) {
	const serial = pLimit(1);
	return {
		name: "prune",
		description: "Remove stale tool transactions from context.",
		getArgumentCompletions(prefix: string) {
			const text = prefix.trim().toLowerCase();
			return ["force", "restore"].filter(value => value.startsWith(text)).map(value => ({ label: value, value }));
		},
		async handler(args: string, { ui, model }: CommandNotifications & Pick<ToolContext, "model">) {
			const operation = args.trim().toLowerCase();
			if (operation && operation !== "force" && operation !== "restore") {
				return ui.notify("usage: /prune [force|restore]", "error");
			}
			await serial(async () => {
				await session.waitForIdle();
				if (operation === "restore") return restore(session, ui);
				if (!operation && !model) return ui.notify("/prune requires an active model", "error");
				prune(session, ui, operation === "force" ? undefined : model);
			});
		},
	};
}

function restore(session: PruneSession, ui: CommandNotifications["ui"]) {
	const target = findRestorablePruneState(session.sessionManager.getBranch());
	if (!target) return ui.notify("No /prune change to restore.", "info");
	const toRestore = newlyHiddenToolCallIds(target);
	const completed = findCompletedToolCallIds(session.sessionManager.buildSessionProjection().messages);
	if (toRestore.some(id => !completed.has(id))) {
		return ui.notify("Cannot restore the most recent /prune change: compaction removed one or more tool transactions. No restore state was written.", "error");
	}
	session.appendEntry(PRUNE_STATE, { operation: "restore", toolCallIds: target.previousToolCallIds, restoredEntryId: target.entryId } satisfies PruneState);
	ui.notify(`Restored the most recent /prune change: ${toRestore.length} tool calls returned to context.`, "info");
}

function prune(session: PruneSession, ui: CommandNotifications["ui"], model: ToolContext["model"]) {
	const { messages: raw, branch } = session.sessionManager.buildSessionProjection();
	const hidden = hiddenToolCallIds(branch);
	const candidates = findCompletedToolCallIds(raw, hidden);
	if (!candidates.size) return ui.notify("No completed tool transactions to prune.", "info");

	const before = pruneToolTransactions(model ? previewMessages(session, raw) : raw, hidden).messages;
	const { messages: after, summary } = pruneToolTransactions(before, candidates);
	const preview = model && previewPruneCost(model, { raw, before, after, candidates });
	if (preview && !preview.shouldPrune) {
		return ui.notify(`Kept context: pruning ${candidates.size} completed calls would cost more on the next prompt.\n${formatCost(preview)}`, "info");
	}
	session.appendEntry(PRUNE_STATE, {
		operation: "prune", previousToolCallIds: [...hidden].sort(), toolCallIds: [...hidden, ...candidates].sort(),
	} satisfies PruneState);
	const removed = `${summary.removedToolCalls} calls, ${summary.removedToolResults} outputs, ${summary.removedAssistantMessages} tool-only assistant messages`;
	ui.notify(preview ? `Pruned ${removed}.\nNext prompt: ${formatCost(preview)}` : `Force-pruned ${removed}.\nCost calculation was skipped.`, "info");
}

function previewMessages({ loadout, systemPrompt }: PruneSession, messages: AgentMessage[]) {
	if (messages.some(message => message.role === "system")) return messages;
	// 旧会话在首次请求前尚未写入 system 消息。
	const active = new Set(loadout.getActiveToolNames());
	const tools = loadout.getAllTools().filter(tool => active.has(tool.name));
	const head = createInitialSystemMessage(systemPrompt, tools.map(({ name, description, parameters }) =>
		toToolDeclaration({ name, description, parameters })));
	return head ? [head, ...messages] : messages;
}

function formatCost(preview: PruneCostPreview): string {
	const tokens = (n: number) => n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
	const usd = (n: number) => `$${n.toFixed(n < 0.01 ? 4 : 3)}`;
	return `${tokens(preview.fullTokens)} -> ${tokens(preview.prunedTokens)} tokens; ${usd(preview.keepCostUsd)} keep vs ${usd(preview.pruneCostUsd)} pruned.`;
}
