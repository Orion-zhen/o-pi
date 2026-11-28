import { isSshSessionCwd } from "../ssh/session-cwd.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { SshWorkspace } from "../ssh/workspace.ts";
import { SshPromptTemplates } from "../prompt-resources/ssh-templates.ts";
import { discoverAgentsPromptPaths } from "../prompt-resources/discovery.ts";

/** 让 Pi prompt templates 额外发现 ~/.agents/prompts 和受信任项目的 .agents/prompts。 */
export default function agentsPromptsExtension(pi: Pick<ExtensionAPI, "on">, ssh?: { workspace: SshWorkspace; localState: string }): void {
	const templates = ssh && new SshPromptTemplates();
	if (templates) pi.on("session_shutdown", () => templates.dispose());
	pi.on("resources_discover", async (event, ctx) => {
		const trusted = ctx.isProjectTrusted();
		const promptPaths = discoverAgentsPromptPaths({ cwd: event.cwd, projectTrusted: !ssh && trusted });
		if (ssh && templates && trusted && isSshSessionCwd(ctx.cwd, ssh.localState)) {
			promptPaths.push(...await templates.discover(ssh.workspace.root, ssh.workspace.native));
		}
		return { promptPaths };
	});
}
