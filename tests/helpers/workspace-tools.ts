import { SessionApprovalStore } from "../../src/harness/tools/approval/rules/store.ts";
import { WorkspaceResources } from "../../src/harness/context/resources/catalog.ts";
import { captureTools } from "./tools.ts";
import { createFileTools } from "../../src/harness/tools/files/register.ts";
import { bindSkillTool } from "../../src/harness/tools/skill.ts";
import { bindShellTools } from "../../src/harness/tools/shell/register.ts";
import { createApprovalGate, type ApprovalPresenter } from "../../src/harness/tools/approval/session.ts";
import { lspCommand } from "../../src/harness/workspace/lsp/commands.ts";
import type { HarnessWorkspace } from "../../src/harness/session/workspace.ts";
import type { GateContext } from "../../src/harness/session/tools/context.ts";
import { selectSkills } from "../../src/harness/context/skills/loader.ts";
import { executeSkillLoad, findSkill } from "../../src/harness/context/skills/executor.ts";
import type { SessionManager } from "../../src/harness/session/history/manager.ts";

export function workspaceTools(workspace: HarnessWorkspace, cwd: string, manager?: SessionManager, file?: string, scope: "user" | "project" = "user", approval: ApprovalPresenter = async () => ({ kind: "denied" })) {
	const { registered, register } = captureTools();
	const target = workspace.openTools();
	const appendEntry = (type: string, data: unknown) => { manager?.appendCustomEntry(type, data); };
	const gate = createApprovalGate({ onApproval() {}, appendEntry, appendUsage() {} }, target, { kind: "interactive", approval, store: new SessionApprovalStore() });
	const files = createFileTools(register, appendEntry, target.files);
	const resources = new WorkspaceResources();
	if (file) resources.extend("skills", file, scope);
	const skills = (ctx: { isProjectTrusted(): boolean }) => selectSkills([...resources.skills.values()], ctx, workspace.project);
	bindSkillTool(register, appendEntry, skills);
	bindShellTools(register, target.shell);
	return {
		registered, prompt: workspace.prompt,
		discover: () => workspace.discoverProjectResources(cwd, new WorkspaceResources()),
		load: (name: string, ctx: { isProjectTrusted(): boolean }) => {
			if (!manager) throw new Error("技能加载需要会话");
			const candidate = findSkill(skills(ctx), name);
			return executeSkillLoad({ appendEntry }, manager, { loadedBy: "manual", candidate });
		},
		lsp: lspCommand(target.lsp, target.site.cwd).handler,
		bash: (command: string, ctx: unknown, onData: (data: Buffer) => void) => target.shell.runUserBash(command, ctx as GateContext, onData),
		async approve(event: unknown, ctx: unknown) {
			const call = event as Parameters<typeof gate.beforeCall>[0];
			const blocked = await gate.beforeCall(call, ctx as GateContext);
			if (blocked) return blocked;
			await files.beforeCall(call, ctx as GateContext);
		},
		files: files as Record<keyof typeof files, (...args: unknown[]) => unknown>,
		async close(ctx: unknown, reason: "quit" | "reload" = "quit") {
			await files.close({ type: "session_shutdown", reason }, ctx as GateContext);
			await workspace.closeTools(reason);
		},
	};
}
