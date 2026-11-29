import { getAgentDir, type Args, type ExtensionAPI, type ExtensionFactory, type InlineExtension } from "@earendil-works/pi-coding-agent";
import agentsPrompts from "./extensions/agents-prompts.ts";
import type { ApprovalPresenter } from "./extensions/approval-gate.ts";
import type { SessionApprovalStore } from "./approval/rules/store.ts";
import autoTitle from "./extensions/auto-title.ts";
import { bindLocalWorkspaceTools, registerWorkspaceTools, WORKSPACE_TOOLS } from "./extensions/workspace-tools.ts";
import { createToolsExtension, type ToolSelectorPresentation } from "./extensions/cmd-slash-tools.ts";
import type { ToolStartupOptions } from "./tool-defaults/initial.ts";
import codemode from "./extensions/codemode.ts";
import codexSpeed from "./extensions/codex-speed.ts";
import toolSearch from "./extensions/tool-search.ts";
import discordPresence from "./extensions/discord-presence.ts";
import mcp, { createModeMcpExtension } from "./extensions/mcp.ts";
import { loadMcpConfig } from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";
import type { SshExtensionSession } from "./extensions/ssh-workspace.ts";
import messagePerformance from "./extensions/message-performance.ts";
import oPet from "./extensions/o-pet.ts";
import modelServices from "./extensions/model-services.ts";
import projectSkills from "./extensions/project-skills.ts";
import prune from "./extensions/prune.ts";
import stats, { type StatsPresenter } from "./extensions/stats.ts";
import { createSubagentExtension, type SubagentExtensionOptions } from "./extensions/subagent.ts";
import systemPrompt, { type SystemPresenter } from "./extensions/system-prompt.ts";
import telemetry from "./extensions/telemetry.ts";
import thinkingPreferences from "./extensions/thinking-preferences.ts";
import usage from "./extensions/usage.ts";
import webTools from "./extensions/web-tools.ts";
import { registerTelemetry, type TelemetryService } from "./telemetry/service.ts";

type StartupOptions = ToolStartupOptions & Pick<Args, "noPromptTemplates" | "noSkills">;

export interface ExtensionProfile {
	startup?: StartupOptions;
	ssh?: SshExtensionSession;
}

interface HarnessOptions extends ExtensionProfile {
	factories?: Partial<Record<"auto-title" | "mcp" | "model-services" | "prune" | "stats" | "usage", ExtensionFactory>>;
	sharedLsp?: boolean;
	tools?: ToolSelectorPresentation;
	approvalPresenter?: ApprovalPresenter;
	approvalStore?: SessionApprovalStore;
	statsPresenter?: StatsPresenter;
	systemPresenter?: SystemPresenter;
	subagent?: SubagentExtensionOptions;
	telemetry?: (pi: ExtensionAPI, service: TelemetryService) => void;
}

/** 工具与遥测在同一个 factory 内装配，每次加载独立创建状态。 */
export function createHarnessExtensions({ startup = {}, ssh, factories = {}, ...bindings }: HarnessOptions): InlineExtension[] {
	return [
		{ name: "message-performance", factory: messagePerformance },
		{ name: "tool-search", builtin: true, factory: toolSearch },
		{ name: "codemode", builtin: true, factory: codemode },
		{ name: "mcp", builtin: true, factory: factories.mcp ?? (ssh ? createModeMcpExtension({
			loadConfig: ctx => loadMcpConfig({ agentDir: getAgentDir(), cwd: ctx.cwd, projectTrusted: false }),
		}) : mcp) },
		...(startup.noPromptTemplates ? [] : [{ name: "agents-prompts", factory: (pi: ExtensionAPI) => agentsPrompts(pi, ssh?.templates()) }]),
		{ name: "auto-title", factory: factories["auto-title"] ?? autoTitle },
		{ name: WORKSPACE_TOOLS, factory(pi) {
			const service = registerTelemetry(pi, ssh?.workspace);
			registerWorkspaceTools(pi, ssh?.bind(pi) ?? bindLocalWorkspaceTools(pi, bindings.sharedLsp), service, bindings.approvalPresenter, bindings.approvalStore);
			createSubagentExtension(bindings.subagent, ssh)(pi, service);
			(bindings.telemetry ?? telemetry)(pi, service);
			webTools(pi, service);
		} },
		{ name: "cmd-slash-tools", factory: createToolsExtension({ ...bindings.tools, startup, ...(ssh && { sshPlatform: ssh.workspace.platform, agentProject: ssh.agentProject }) }) },
		{ name: "codex-speed", factory: codexSpeed },
		{ name: "discord-presence", factory: pi => discordPresence(pi, ssh?.workspace.root) },
		...(ssh || startup.noSkills ? [] : [{ name: "project-skills", factory: projectSkills }]),
		{ name: "o-pet", factory: oPet },
		{ name: "model-services", factory: factories["model-services"] ?? modelServices },
		{ name: "prune", factory: factories.prune ?? prune },
		{ name: "stats", factory: factories.stats ?? (pi => stats(pi, bindings.statsPresenter, ssh?.prompt)) },
		// 技能工具须先读取 SDK 索引，之后才能合成提示词。
		{ name: "system-prompt", factory: pi => systemPrompt(pi, bindings.systemPresenter, ssh?.prompt) },
		{ name: "thinking-preferences", factory: thinkingPreferences },
		{ name: "usage", factory: factories.usage ?? usage },
	];
}
