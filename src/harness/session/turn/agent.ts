import { Agent, type AgentOptions, type ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import { convertToLlm } from "../../context/convert.ts";
import type { SessionManager } from "../history/manager.ts";
import { applyPersistedToolPruning } from "../../context/prune/state.ts";

export function createSessionAgent(
	manager: Pick<SessionManager, "getSessionId" | "getBranch" | "buildSessionContext" | "appendModelChange" | "appendThinkingLevelChange">,
	model: Model<Api> | undefined, thinkingLevel: ThinkingLevel, blockImages: () => boolean,
	{ transformContext, ...options }: Omit<AgentOptions, "initialState" | "convertToLlm" | "sessionId">,
) {
	const context = manager.buildSessionContext();
	const agent = new Agent({
		...options, sessionId: manager.getSessionId(), initialState: { ...(model && { model }), thinkingLevel, messages: context.messages },
		transformContext: async (messages, signal) => applyPersistedToolPruning(transformContext ? await transformContext(messages, signal) : messages, manager.getBranch()),
		convertToLlm: messages => convertToLlm(messages, blockImages()),
	});
	if (model && !context.model) manager.appendModelChange(model.provider, model.id);
	if (!manager.getBranch().some(entry => entry.type === "thinking_level_change")) manager.appendThinkingLevelChange(thinkingLevel);
	return agent;
}
