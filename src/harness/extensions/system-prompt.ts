import { type ExtensionCommandContext, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

import type { PromptWorkspace } from "../system-prompt/service.ts";
import { readCurrentSystemPrompt } from "../system-prompt/current.ts";
import { canPresent, type Presenter } from "../presentation/presenter.ts";

export type SystemPresenter = Presenter<(ctx: ExtensionCommandContext, prompt: string) => Promise<void>>;

const SYSTEM_COMMAND_DESCRIPTION = "Show the current synthesized system prompt.";

export function registerPromptPreparation(pi: ExtensionAPI, workspace: PromptWorkspace): void {
	pi.on("before_agent_start", ({ systemPromptOptions }, ctx) => workspace.prepare(systemPromptOptions, ctx));
}

/** 请求与空闲预览使用同一工作区准备提示词。 */
export default function systemPrompt(pi: ExtensionAPI, present: SystemPresenter | undefined, workspace: PromptWorkspace): void {
	registerPromptPreparation(pi, workspace);
	pi.registerCommand("system", {
		description: SYSTEM_COMMAND_DESCRIPTION,
		async handler(_args, ctx) {
			if (present === undefined || !canPresent(ctx, present)) return;
			const prompt = await readCurrentSystemPrompt(ctx, workspace);
			await present.show(ctx, prompt);
		},
	});
}
