import type { Usage } from "@earendil-works/pi-ai";
import type { ApprovalStatusEvent } from "../tools/approval/events.ts";
import type { SubagentRun } from "../tools/subagent/types.ts";

export interface UsageRecorder {
	appendUsage(data: { kind: string; provider: string; model: string; usage: Usage; note?: string }): void;
}
export interface EntryWriter {
	appendEntry(type: string, data: unknown): void;
}
export type ApprovalPort = UsageRecorder & { onApproval(event: ApprovalStatusEvent): void };
export type SubagentPort = ApprovalPort & {
	readonly pause: AbortSignal;
	resumeRun(id: string): SubagentRun | undefined;
	deferRun(id: string, run: SubagentRun): void;
	loadout: { getActiveToolNames(): string[]; getAllTools(): { name: string }[] };
};
