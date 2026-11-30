import {
	type ExtensionAPI,
	type ExtensionCommandContext,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { executeSkillLoad, findSkill } from "./executor.ts";
import { isValidSkillName } from "./frontmatter.ts";
import type { ProjectSkillIndex } from "./types.ts";
import { commandSkills } from "./loader.ts";
import { loadedSkillsByName } from "./state.ts";
import { SKILL_CONTEXT_MESSAGE, type SkillLoadDetails } from "./types.ts";

export function registerSkillCommands(pi: ExtensionAPI, project?: ProjectSkillIndex): void {
	pi.registerCommand("skill", {
		description: "Show skills disclosed on this branch",
		async handler(args, ctx) {
			if (args.trim().length > 0) {
				ctx.ui.notify("usage: /skill", "warning");
				return;
			}
			showSkillStatus(ctx);
		},
	});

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
	const local = commandSkills(pi.getCommands());
	const skills = project?.select(local, ctx.isProjectTrusted()) ?? local;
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

function showSkillStatus(ctx: Pick<ExtensionCommandContext, "sessionManager" | "ui">): void {
	const loads = loadedSkillsByName(ctx.sessionManager.getBranch());
	const lines = [...loads.values()].map((load) => `  ${load.name} · ${load.scope} · ${load.loadedBy}`);
	ctx.ui.notify(["Disclosed skills:", ...(lines.length > 0 ? lines : ["  none"])].join("\n"), "info");
}

function parseSkillInvocation(text: string): { name: string; text: string } | undefined {
	const match = text.match(/^\/skill:([^\s]+)(?:\s+|$)/);
	const name = match?.[1];
	if (match === null || name === undefined || !isValidSkillName(name)) return undefined;
	return { name, text: text.slice(match[0].length) };
}
