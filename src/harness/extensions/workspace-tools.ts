import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { SessionApprovalStore } from "../approval/rules/store.ts";
import type { ToolTelemetrySink } from "../register-tool.ts";
import approvalGate, { type ApprovalPresenter } from "./approval-gate.ts";
import fileTools from "./file-tools.ts";
import shellTools from "./shell-tools.ts";
import skillContext from "./skill-context.ts";
import type { SshExtensionSession } from "./ssh-workspace.ts";

export const WORKSPACE_TOOLS = "tools-runtime";

export function registerWorkspaceTools(pi: ExtensionAPI, ssh?: SshExtensionSession, telemetry?: ToolTelemetrySink,
	presenter?: ApprovalPresenter, store?: SessionApprovalStore): void {
	const target = ssh?.bind(pi);
	approvalGate(pi, presenter, store, target);
	shellTools(pi, telemetry, target);
	fileTools(pi, telemetry, target);
	skillContext(pi, telemetry, target?.project);
	// 提示词会收起技能索引，须先让技能工具读取 SDK 发现的候选项。
	if (ssh) pi.on("before_agent_start", async (event, ctx) => { await ssh.prompt.prepare(event.systemPromptOptions, ctx); });
}
