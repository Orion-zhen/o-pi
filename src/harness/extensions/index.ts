import { getAgentDir, type Args, type ExtensionAPI, type ExtensionFactory, type InlineExtension } from "@earendil-works/pi-coding-agent";
import agentsPrompts from "./agents-prompts.ts";
import type { ApprovalPresenter } from "./approval-gate.ts";
import type { SessionApprovalStore } from "../approval/rules/store.ts";
import autoTitle from "./auto-title.ts";
import { bindLocalWorkspaceTools, registerWorkspaceTools, WORKSPACE_TOOLS } from "./workspace-tools.ts";
import { createToolsExtension, type ToolSelectorPresentation } from "./cmd-slash-tools.ts";
import type { ToolStartupOptions } from "../tool-defaults/initial.ts";
import codemode from "./codemode.ts";
import codexSpeed from "./codex-speed.ts";
import toolSearch from "./tool-search.ts";
import discordPresence from "./discord-presence.ts";
import mcp, { createModeMcpExtension } from "./mcp.ts";
import { loadMcpConfig } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";
import type { SshExtensionSession } from "./ssh-workspace.ts";
import messagePerformance from "./message-performance.ts";
import oPet from "./o-pet.ts";
import modelServices from "./model-services.ts";
import projectSkills from "./project-skills.ts";
import prune from "./prune.ts";
import stats, { type StatsPresenter } from "./stats.ts";
import { createSubagentExtension, type SubagentExtensionOptions } from "./subagent.ts";
import systemPrompt, { type SystemPresenter } from "./system-prompt.ts";
import telemetry from "./telemetry.ts";
import thinkingPreferences from "./thinking-preferences.ts";
import usage from "./usage.ts";
import webTools from "./web-tools.ts";
import { registerTelemetry, type TelemetryService } from "../telemetry/service.ts";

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
