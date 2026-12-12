import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import type { EventBus } from "./events.ts";

export interface UsageRecorder {
	appendUsage(data: { kind: string; provider: string; model: string; usage: Usage; note?: string }): void;
}
export interface EntryWriter {
	appendEntry(type: string, data: unknown): void;
}
export type ApprovalPort = UsageRecorder & { events: EventBus };
export type SubagentPort = ApprovalPort & { getActiveTools(): string[]; getAllTools(): { name: string }[]; getThinkingLevel(): ThinkingLevel };
