import { getCurrentSystemPrompt, getSystemMessageText } from "@earendil-works/pi-ai";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { BuildSystemPromptOptions } from "./options.ts";
import type { PromptWorkspace } from "./service.ts";
import { normalizeBuildSystemPromptOptions } from "./options.ts";
import { preparedSections } from "./sections.ts";

type PromptHistory = { buildSessionProjection(): { messages: AgentMessage[] } };

/** 运行中读实际指令，空闲时回放当前分支。仅在分支没有已保存指令时读取工作区。 */
export async function currentSystemPrompt(live: string | undefined, history: PromptHistory, preview: () => Promise<string>) {
	if (live !== undefined) return live;
	const { messages } = history.buildSessionProjection();
	return messages.some(message => message.role === "system") ? getCurrentSystemPrompt(messages) : preview();
}

export function readCurrentSystemPrompt(ctx: {
	cwd: string; isIdle(): boolean; getSystemPrompt(): string; getSystemPromptOptions(): BuildSystemPromptOptions;
	sessionManager: PromptHistory; isProjectTrusted(): boolean;
}, workspace: PromptWorkspace) {
	return currentSystemPrompt(ctx.isIdle() ? undefined : ctx.getSystemPrompt(), ctx.sessionManager, async () => {
		const options = normalizeBuildSystemPromptOptions(ctx.getSystemPromptOptions());
		await workspace.prepare(options, ctx);
		return options.forceSystemPrompt ?? getSystemMessageText({ role: "system", content: "", sections: preparedSections(options), timestamp: 0 });
	});
}
