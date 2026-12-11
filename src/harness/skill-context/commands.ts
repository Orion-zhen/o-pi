import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { executeSkillLoad, findSkill } from "./executor.ts";
import { isValidSkillName } from "./frontmatter.ts";
import type { ProjectSkillIndex } from "./types.ts";
import { commandSkills } from "./loader.ts";
import { loadedSkillsByName } from "./state.ts";
import { SKILL_CONTEXT_MESSAGE, type SkillLoadDetails } from "./types.ts";

type SkillStatusContext = { ui: Pick<ExtensionCommandContext["ui"], "notify">; sessionManager: Pick<ExtensionContext["sessionManager"], "getBranch"> };

export function registerSkillStatus(pi: Pick<ExtensionAPI, "registerCommand">): void {
	pi.registerCommand("skill", skillStatusCommand);
}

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

export function registerSkillInput(pi: ExtensionAPI, project?: ProjectSkillIndex) {
	pi.on("input", async (event, ctx) => {
		const invocation = parseSkillInvocation(event.text);
		if (invocation === undefined) return;
		try {
			await loadSkillCommand(pi, invocation.name, ctx, project);
		} catch (error) {
			ctx.ui.notify(error instanceof Error ? error.message : "skill loading failed.", "error");
			return { action: "handled" };
		}
		return invocation.text.length > 0 ? { action: "transform", text: invocation.text } : { action: "handled" };
	});
}

async function loadSkillCommand(
	pi: Pick<ExtensionAPI, "appendEntry" | "getCommands" | "sendMessage">,
	name: string,
	ctx: Pick<ExtensionContext, "sessionManager" | "isProjectTrusted">,
	project?: ProjectSkillIndex,
): Promise<void> {
	const skills = commandSkills(pi.getCommands(), ctx, project);
	const result = await executeSkillLoad(pi, ctx.sessionManager, {
		loadedBy: "manual", candidate: findSkill(skills, name),
	});
	pi.sendMessage<SkillLoadDetails>({
		customType: SKILL_CONTEXT_MESSAGE,
		content: result.content,
		display: true,
		details: result.details,
	}, { triggerTurn: false });
}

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
