import type { ExtensionAPI, SessionEntry, Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type Component } from "@earendil-works/pi-tui";
import { latestPruneEntry, newlyHiddenToolCallIds, readPruneEntry, PRUNE_STATE, type PruneState } from "../../../harness/prune/prune.ts";

interface PruneSummary {
	entryId: string;
	operation: PruneState["operation"];
	changed: number | undefined;
	hidden: number;
}

let latest: PruneSummary | undefined;

export function syncPruneTuiState(entries: readonly SessionEntry[]): void {
	const state = latestPruneEntry(entries);
	if (!state) {
		latest = undefined;
		return;
	}
	const checkpoint = state.operation === "prune" ? state : readPruneEntry(entries.find(entry => entry.id === state.restoredEntryId));
	const changed = checkpoint?.operation === "prune" ? newlyHiddenToolCallIds(checkpoint).length : undefined;
	latest = { entryId: state.entryId, operation: state.operation, changed, hidden: state.toolCallIds.length };
}

export function resetPruneTuiState(): void {
	latest = undefined;
}

class PruneSummaryComponent implements Component {
	constructor(private readonly entryId: string, private readonly theme: Pick<Theme, "fg">) {}

	render(width: number): string[] {
		if (latest?.entryId !== this.entryId || width <= 0) return [];
		const verb = latest.operation === "prune" ? "hid" : "restored";
		const change = latest.changed === undefined ? verb : `${verb} ${latest.changed} tool calls`;
		return [truncateToWidth(this.theme.fg("dim", `prune: ${change}; ${latest.hidden} hidden`), width)];
	}

	invalidate(): void {}
}

export function registerPruneEntryRenderer(pi: Pick<ExtensionAPI, "registerEntryRenderer">): void {
	pi.registerEntryRenderer(PRUNE_STATE, (entry, _options, theme) => {
		if (!readPruneEntry(entry)) return undefined;
		return new PruneSummaryComponent(entry.id, theme);
	});
}
