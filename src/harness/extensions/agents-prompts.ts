import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { userPromptPaths } from "../prompt-resources/discovery.ts";

export interface ProjectTemplates {
	discover(cwd: string): string[] | Promise<string[]>;
	dispose?(): Promise<void>;
}

export default function agentsPromptsExtension(pi: Pick<ExtensionAPI, "on">, project: ProjectTemplates): void {
	if (project.dispose) pi.on("session_shutdown", project.dispose.bind(project));
	pi.on("resources_discover", async (_event, ctx) => {
		const promptPaths = userPromptPaths();
		if (ctx.isProjectTrusted()) promptPaths.push(...await project.discover(ctx.cwd));
		return { promptPaths };
	});
}
