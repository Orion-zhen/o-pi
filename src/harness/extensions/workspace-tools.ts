import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { SessionApprovalStore } from "../approval/rules/store.ts";
import type { ToolTelemetrySink } from "./register-tool.ts";
import type { FileRoutes } from "../file-tools/pi/routes.ts";
import type { ShellSkillSite } from "../shell-tools/skill-resource.ts";
import { createShellCalls, type ShellWorkspace } from "../shell-tools/prepare.ts";
import { bindFileWorkspace, type FileWorkspace } from "../file-tools/pi/workspace.ts";
import { registerLspCommands, type LspCommands } from "../lsp/adapters/commands.ts";
import type { ProjectSkillIndex } from "../skill-context/types.ts";
import approvalGate, { type ApprovalPresenter, type ApprovalWorkspace } from "./approval-gate.ts";
import fileTools from "./file-tools.ts";
import shellTools from "./shell-tools.ts";
import skillContext from "./skill-context.ts";

export const WORKSPACE_TOOLS = "tools-runtime";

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

export function registerWorkspaceTools(pi: ExtensionAPI, target: WorkspaceTools, telemetry?: ToolTelemetrySink,
	presenter?: ApprovalPresenter, store?: SessionApprovalStore): void {
	registerLspCommands(pi, target.lsp, target.site.cwd);
	approvalGate(pi, target, presenter, store);
	shellTools(pi, target.shell, telemetry);
	fileTools(pi, target.files, telemetry);
	skillContext(pi, telemetry, target.project);
}
