import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { getCurrentSystemMessage, getCurrentSystemPrompt, getSystemMessageText } from "@earendil-works/pi-ai";
import type { SessionManager } from "../../session/history/manager.ts";
import type { SystemPromptOptions } from "./options.ts";
import type { PromptWorkspace } from "./service.ts";
import { systemPromptUpdates } from "./sections.ts";

interface PromptContext {
	cwd: string;
	isProjectTrusted(): boolean;
	promptOptions(): SystemPromptOptions;
}

export async function prepareSystemPrompt(ctx: PromptContext, workspace: PromptWorkspace, messages: AgentMessage[]) {
	const base = await workspace.prepare(ctx.promptOptions(), ctx);
	if (!base) throw new Error("Session belongs to a different workspace");
	return { base, updates: systemPromptUpdates(messages, base) };
}

/** 运行中读实际指令，空闲时回放当前分支。仅在分支没有已保存指令时读取工作区。 */
export async function readCurrentSystemPrompt(ctx: PromptContext & {
	live: string | undefined;
	sessionManager: SessionManager;
}, workspace: PromptWorkspace) {
	if (ctx.live !== undefined) return ctx.live;
	const { messages } = ctx.sessionManager.buildSessionProjection();
	const saved = getCurrentSystemMessage(messages);
	if (saved) return getSystemMessageText(saved);

	const { updates } = await prepareSystemPrompt(ctx, workspace, messages);
	return getCurrentSystemPrompt(updates);
}
