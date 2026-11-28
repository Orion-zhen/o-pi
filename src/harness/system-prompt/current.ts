import { getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { prepareRuntimePrompt, type PromptWorkspace } from "./service.ts";
import { buildSystemPrompt, normalizeBuildSystemPromptOptions } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/system-prompt.js";

/** 运行中使用 SDK 的请求投影，空闲时从当前分支重放已持久化的指令。 */
export async function readCurrentSystemPrompt(ctx: Pick<ExtensionCommandContext, "cwd" | "isIdle" | "getSystemPrompt" | "getSystemPromptOptions" | "sessionManager" | "isProjectTrusted">, workspace?: PromptWorkspace): Promise<string> {
	if (!ctx.isIdle()) return ctx.getSystemPrompt();
	if (process.env.PI_SUBAGENT_FORK !== "1") {
		const messages = ctx.sessionManager.buildSessionProjection().messages;
		if (messages.some((message) => message.role === "system")) return getCurrentSystemPrompt(messages);
	}
	const options = normalizeBuildSystemPromptOptions(ctx.getSystemPromptOptions());
	const prepared = workspace ? await workspace.prepare(options, ctx)
		: await prepareRuntimePrompt(options, ctx.cwd);
	return buildSystemPrompt(prepared);
}
