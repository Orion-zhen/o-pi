import { isValidSkillName } from "./frontmatter.ts";
import { loadedSkillsByName } from "./state.ts";

type SkillStatusContext = import("../../session/tools/context.ts").CommandNotifications & { sessionManager: Pick<import("../../session/history/manager.ts").SessionManager, "getBranch"> };

export const skillStatusCommand = {
	name: "skill",
	description: "Show skills disclosed on this branch",
	async handler(args: string, ctx: SkillStatusContext) {
		if (args.trim().length > 0) {
			ctx.ui.notify("usage: /skill", "warning");
			return;
		}
		showSkillStatus(ctx);
	},
};

function showSkillStatus(ctx: SkillStatusContext): void {
	const loads = loadedSkillsByName(ctx.sessionManager.getBranch());
	const lines = [...loads.values()].map((load) => `  ${load.name} · ${load.scope} · ${load.loadedBy}`);
	ctx.ui.notify(["Disclosed skills:", ...(lines.length > 0 ? lines : ["  none"])].join("\n"), "info");
}

export function parseSkillInvocation(text: string): { name: string; text: string } | undefined {
	const match = text.match(/^\/skill:([^\s]+)(?:\s+|$)/);
	const name = match?.[1];
	if (match === null || name === undefined || !isValidSkillName(name)) return undefined;
	return { name, text: text.slice(match[0].length) };
}
