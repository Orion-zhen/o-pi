import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import pLimit from "p-limit";
import { previewPruneCost, type PruneCostPreview } from "./cost.ts";
import {
	findCompletedToolCallIds, findRestorablePruneState, hiddenToolCallIds, newlyHiddenToolCallIds,
	pruneToolTransactions, type PruneState, type PruneSummary,
} from "./prune.ts";

export type PruneOperation = "prune" | "force" | "restore";

export type PruneOperationOutcome =
	| { code: "PRUNED"; preview: PruneCostPreview; result: PruneSummary }
	| { code: "FORCE_PRUNED"; result: PruneSummary }
	| { code: "RESTORED"; restoredToolCalls: number }
	| { code: "NO_CANDIDATES" | "NO_RESTORE" | "MODEL_REQUIRED" | "RESTORE_COMPACTED" }
	| { code: "RETAINED"; candidateToolCalls: number; preview: PruneCostPreview };

export interface PruneServicePort {
	waitForIdle(): Promise<void>;
	getMessages(): AgentMessage[];
	withPreviewSystemMessage(messages: AgentMessage[]): AgentMessage[];
	getBranch(): SessionEntry[];
	appendState(state: PruneState): void;
}

interface PruneExecutionInput {
	operation: PruneOperation;
	model: Model<Api> | undefined;
	port: PruneServicePort;
}

export class PruneService {
	private readonly serial = pLimit(1);

	execute({ operation, model, port }: PruneExecutionInput): Promise<PruneOperationOutcome> {
		return this.serial(async () => {
			await port.waitForIdle();
			if (operation === "restore") return restorePrune(port);
			if (operation === "force") return prune(port);
			return model ? prune(port, model) : { code: "MODEL_REQUIRED" };
		});
	}
}

function prune(port: PruneServicePort, model?: Model<Api>): PruneOperationOutcome {
	const raw = port.getMessages();
	const hidden = hiddenToolCallIds(port.getBranch());
	const candidates = findCompletedToolCallIds(raw, hidden);
	if (!candidates.size) return { code: "NO_CANDIDATES" };

	const before = pruneToolTransactions(model ? port.withPreviewSystemMessage(raw) : raw, hidden).messages;
	const { messages: after, summary } = pruneToolTransactions(before, candidates);
	const preview = model && previewPruneCost(model, { raw, before, after, candidates });
	if (preview && !preview.shouldPrune) return { code: "RETAINED", candidateToolCalls: candidates.size, preview };

	port.appendState({ operation: "prune", previousToolCallIds: [...hidden].sort(), toolCallIds: [...hidden, ...candidates].sort() });
	return preview ? { code: "PRUNED", preview, result: summary } : { code: "FORCE_PRUNED", result: summary };
}

function restorePrune(port: PruneServicePort): PruneOperationOutcome {
	const target = findRestorablePruneState(port.getBranch());
	if (!target) return { code: "NO_RESTORE" };
	const toRestore = newlyHiddenToolCallIds(target);
	const completed = findCompletedToolCallIds(port.getMessages());
	if (toRestore.some(id => !completed.has(id))) return { code: "RESTORE_COMPACTED" };

	port.appendState({ operation: "restore", toolCallIds: target.previousToolCallIds, restoredEntryId: target.entryId });
	return { code: "RESTORED", restoredToolCalls: toRestore.length };
}
