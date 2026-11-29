import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { SessionApprovalStore } from "../approval/rules/store.ts";
import type { ToolTelemetrySink } from "../register-tool.ts";
import { createShellCalls } from "../shell-runtime/prepare.ts";
import { localFileWorkspace, type FileWorkspace } from "../file-tools/pi/workspace.ts";
import { localLspCommands, lspManager, registerLspCommands } from "../lsp/index.ts";
import type { RemoteProjectSkills } from "../skill-context/remote-project.ts";
import approvalGate, { type ApprovalPresenter, type ApprovalWorkspace } from "./approval-gate.ts";
import fileTools from "./file-tools.ts";
import shellTools from "./shell-tools.ts";
import skillContext from "./skill-context.ts";

export const WORKSPACE_TOOLS = "tools-runtime";

interface WorkspaceTools extends ApprovalWorkspace {
	files: FileWorkspace;
	lsp: typeof localLspCommands;
	project?: RemoteProjectSkills | undefined;
}

export function bindLocalWorkspaceTools(pi: ExtensionAPI, sharedLsp = false): WorkspaceTools {
	pi.on("session_shutdown", async ({ reason }) => {
		if (reason === "reload" || reason === "quit" && !sharedLsp) await localLspCommands.reload();
	});
	return { shell: createShellCalls(), files: localFileWorkspace(lspManager), lsp: localLspCommands };
}

export function registerWorkspaceTools(pi: ExtensionAPI, target: WorkspaceTools, telemetry?: ToolTelemetrySink,
	presenter?: ApprovalPresenter, store?: SessionApprovalStore): void {
	registerLspCommands(pi, target.lsp);
	approvalGate(pi, target, presenter, store);
	shellTools(pi, target.shell, telemetry);
	fileTools(pi, target.files, telemetry);
	skillContext(pi, telemetry, target.project);
}
