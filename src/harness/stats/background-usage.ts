import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export type ModelUsage = Pick<AssistantMessage, "provider" | "model" | "responseModel" | "usage">;

export function recordModelUsage(pi: Pick<ExtensionAPI, "appendUsage">, kind: string, message: ModelUsage, note?: string) {
	pi.appendUsage({ kind, provider: message.provider, model: message.responseModel ?? message.model, usage: message.usage, ...(note !== undefined && { note }) });
}
