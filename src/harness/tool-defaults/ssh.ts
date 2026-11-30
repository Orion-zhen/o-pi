import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DEFAULT_TOOL_NAMES } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/settings-manager.js";
import { isMcpToolName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/mcp-servers.js";
import { workspaceShells } from "../shell-runtime/platform.ts";
import type { SshExtensionSession } from "../extensions/ssh-workspace.ts";

export interface SshToolDefaults {
	base: string[];
	entries: string[] | undefined;
	save?(tools: readonly string[]): Promise<string>;
}

export async function loadSshToolDefaults({ workspace, isProjectTrusted }: SshExtensionSession, ctx: ExtensionContext,
	active: readonly string[], noExtensions = false): Promise<SshToolDefaults> {
	const [shell] = workspaceShells(workspace.platform);
	const base = DEFAULT_TOOL_NAMES.map(name => name === "bash" ? shell : name);
	if (!noExtensions) base.push("ls", "find", "grep", "skill", "webfetch", "websearch", "tool_search");
	base.push(...active.filter(isMcpToolName));
	if (isProjectTrusted(ctx)) {
		try {
			const project: SshToolDefaults = {
				base, entries: await workspace.readToolDefaults(),
				async save(tools) {
					project.entries = await workspace.saveToolDefaults(tools);
					return `${workspace.host}:${workspace.paths.join(workspace.root, ".pi", "settings.json")}`;
				},
			};
			return project;
		} catch (error) {
			ctx.ui.notify(`Could not load SSH .pi/settings.json: ${error instanceof Error ? error.message : String(error)}`, "error");
		}
	}
	return { base, entries: undefined };
}
