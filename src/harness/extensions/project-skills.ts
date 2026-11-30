import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { discoverAncestorPiSkillPaths } from "../skill-context/discovery.ts";

/** 让项目 .pi/skills 与 .agents/skills 一样支持从 cwd 向上发现。 */
type DiscoverSkills = (cwd: string, ctx: ExtensionContext) => string[] | Promise<string[]>;

export default function projectSkillsExtension(pi: Pick<ExtensionAPI, "on">, discover: DiscoverSkills = discoverAncestorPiSkillPaths): void {
	pi.on("resources_discover", async (event, ctx) => ({
		skillPaths: ctx.isProjectTrusted() ? await discover(event.cwd, ctx) : [],
	}));
}
