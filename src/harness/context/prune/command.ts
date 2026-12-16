import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { createInitialSystemMessage, toToolDeclaration, type AssistantMessage } from "@earendil-works/pi-ai";
import pLimit from "p-limit";
import { isRecord } from "../../platform/record.ts";
import { previewContextEdits } from "../../session/history/projection.ts";
import type { ContextEdit, SessionProjection } from "../../session/history/types.ts";
import type { GateContext } from "../../session/tools/context.ts";
import type { WorkspaceCommand } from "../../session/tools/execution.ts";
import type { WorkspaceSession } from "../../session/workspace-session.ts";
import { previewPruneCost, type PruneCostPreview } from "./cost.ts";

export function pruneCommand(session: WorkspaceSession): WorkspaceCommand {
	const serial = pLimit(1);
	return {
		name: "prune",
		description: "Remove completed tool transactions from context.",
		getArgumentCompletions(prefix) {
			return "force".startsWith(prefix.trim().toLowerCase()) ? [{ label: "force", value: "force" }] : [];
		},
		async handler(args, { ui, model }) {
			const operation = args.trim().toLowerCase();
			if (operation && operation !== "force") return ui.notify("usage: /prune [force]", "error");
			if (!operation && !model) return ui.notify("/prune requires an active model", "error");
			await serial(async () => {
				await session.waitForIdle();
				prune(session, ui, operation === "force" ? undefined : model);
			});
		},
	};
}

function planPrune({ entries }: SessionProjection) {
	const results = new Map<string, string>();
	for (const { sourceEntry, messages: [message] } of entries) {
		if (message?.role !== "toolResult") continue;
		if (isRecord(message.details) && message.details.status === "paused") continue;
		results.set(message.toolCallId, sourceEntry.id);
	}
	if (!results.size) return;

	const edits: ContextEdit[] = [];
	let calls = 0, assistants = 0;
	for (const { sourceEntry, messages: [message] } of entries) {
		if (message?.role !== "assistant") continue;
		const outputs: ContextEdit[] = [];
		let content: AssistantMessage["content"] = [];
		for (const block of message.content) {
			const targetId = block.type === "toolCall" && results.get(block.id);
			if (targetId) outputs.push({ targetId, replacement: null });
			else content.push(block);
		}
		if (!outputs.length) continue;
		if (!content.some(block => block.type === "toolCall")) content = content.filter(block => block.type !== "thinking");
		edits.push({ targetId: sourceEntry.id, replacement: content.length ? { content } : null }, ...outputs);
		calls += outputs.length;
		if (!content.length) assistants++;
	}
	if (calls) return { edits, calls, assistants };
}

function prune(session: WorkspaceSession, ui: GateContext["ui"], model: GateContext["model"]) {
	const projection = session.sessionManager.buildSessionProjection();
	const plan = planPrune(projection);
	if (!plan) return ui.notify("No completed tool transactions to prune.", "info");
	const { edits, calls, assistants } = plan;
	let preview: PruneCostPreview | undefined;
	if (model) {
		const before = projection.messages;
		const after = previewContextEdits(projection, edits);
		// 旧会话在首次请求前尚未写入 system 消息。
		const head = before.some(message => message.role === "system") ? undefined
			: createInitialSystemMessage(session.systemPrompt, session.state.tools.map(toToolDeclaration));
		const visible = (messages: AgentMessage[]) => session.loadout.filterHiddenDeclarations(head ? [head, ...messages] : messages);
		preview = previewPruneCost(model, visible(before), visible(after));
		if (!preview.shouldPrune) {
			return ui.notify(`Kept context: pruning ${calls} completed calls would cost more on the next prompt.\n${formatCost(preview)}`, "info");
		}
	}
	session.editContext(edits);
	const removed = `${calls} calls, ${calls} outputs, ${assistants} tool-only assistant messages`;
	ui.notify(preview ? `Pruned ${removed}.\nNext prompt: ${formatCost(preview)}` : `Force-pruned ${removed}.\nCost calculation was skipped.`, "info");
}

function formatCost(preview: PruneCostPreview): string {
	const tokens = (n: number) => n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
	const usd = (n: number) => `$${n.toFixed(n < 0.01 ? 4 : 3)}`;
	return `${tokens(preview.fullTokens)} -> ${tokens(preview.prunedTokens)} tokens; ${usd(preview.keepCostUsd)} keep vs ${usd(preview.pruneCostUsd)} pruned.`;
}
