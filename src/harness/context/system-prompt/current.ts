import { getCurrentSystemMessage, getSystemMessageText } from "@earendil-works/pi-ai";
import type { SessionManager } from "../../session/history/manager.ts";
import type { SystemPromptOptions } from "./options.ts";
import type { PromptWorkspace } from "./service.ts";
import { preparedSections } from "./sections.ts";

/** 运行中读实际指令，空闲时回放当前分支。仅在分支没有已保存指令时读取工作区。 */
export async function readCurrentSystemPrompt(ctx: {
	cwd: string;
	live: string | undefined;
	sessionManager: SessionManager;
	isProjectTrusted(): boolean;
	promptOptions(): SystemPromptOptions;
}, workspace: PromptWorkspace) {
	if (ctx.live !== undefined) return ctx.live;
	const { messages } = ctx.sessionManager.buildSessionProjection();
	const saved = getCurrentSystemMessage(messages);
	if (saved) return getSystemMessageText(saved);

	const options = ctx.promptOptions();
	await workspace.prepare(options, ctx);
	return getSystemMessageText({ role: "system", content: "", sections: preparedSections(options), timestamp: 0 });
}
