import type { UsageRecorder } from "../runtime/session/contracts.ts";
import type { AssistantMessage } from "@earendil-works/pi-ai";

export type ModelUsage = Pick<AssistantMessage, "provider" | "model" | "responseModel" | "usage">;

export function recordModelUsage(pi: UsageRecorder, kind: string, message: ModelUsage, note?: string) {
	pi.appendUsage({ kind, provider: message.provider, model: message.responseModel ?? message.model, usage: message.usage, ...(note !== undefined && { note }) });
}
