import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import type { ApprovalStatusEvent } from "../tools/approval/events.ts";

export interface UsageRecorder {
	appendUsage(data: { kind: string; provider: string; model: string; usage: Usage; note?: string }): void;
}
export interface EntryWriter {
	appendEntry(type: string, data: unknown): void;
}
export type ApprovalPort = UsageRecorder & { onApproval(event: ApprovalStatusEvent): void };
export type SubagentPort = ApprovalPort & { getActiveTools(): string[]; getAllTools(): { name: string }[]; getThinkingLevel(): ThinkingLevel };
