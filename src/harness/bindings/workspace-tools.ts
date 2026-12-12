import type { FileRoutes } from "../file-tools/pi/routes.ts";
import type { ShellSkillSite } from "../shell-tools/skill-resource.ts";
import { createShellCalls, type ShellWorkspace } from "../shell-tools/prepare.ts";
import { bindFileWorkspace, type FileWorkspace } from "../file-tools/pi/workspace.ts";
import { type LspCommands } from "../lsp/adapters/commands.ts";
import type { ProjectSkillIndex } from "../skill-context/types.ts";
import type { ApprovalWorkspace } from "./approval-gate.ts";

export interface WorkspaceTools extends ApprovalWorkspace {
	files: FileWorkspace;
	lsp: LspCommands;
	project?: ProjectSkillIndex | undefined;
}

export function bindWorkspaceTools(routes: FileRoutes, lsp: LspCommands, prepare: ShellWorkspace["prepare"],
	project?: ProjectSkillIndex): WorkspaceTools {
	const site = routes.workspace.location;
	const skills: ShellSkillSite = {
		paths: site.paths, realpathExisting: site.realpathExisting,
		denial(source, trusted) {
			const owner = routes.skillSite(source, trusted);
			if (owner === routes.workspace) return;
			return owner ? "Shell cannot access skills on another filesystem. Use file tools instead." : "Skill is not authorized in this workspace.";
		},
	};
	return { site, shell: createShellCalls({ ...site, prepare, skills }), files: bindFileWorkspace(routes), lsp, project };
}
