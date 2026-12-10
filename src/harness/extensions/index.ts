import { type Args, type ExtensionAPI, type ExtensionFactory, type InlineExtension } from "@earendil-works/pi-coding-agent";
import agentsPrompts from "./agents-prompts.ts";
import type { ApprovalPresenter } from "./approval-gate.ts";
import type { SessionApprovalStore } from "../approval/rules/store.ts";
import autoTitle from "./auto-title.ts";
import { registerWorkspaceTools, WORKSPACE_TOOLS } from "./workspace-tools.ts";
import { createToolsExtension, type ToolSelectorPresentation } from "./cmd-slash-tools.ts";
import type { ToolStartupOptions } from "../tool-defaults/initial.ts";
import codemode from "./codemode.ts";
import codexSpeed from "./codex-speed.ts";
import toolSearch from "./tool-search.ts";
import discordPresence from "./discord-presence.ts";
import { createModeMcpExtension } from "./mcp.ts";
import { localSession, type HarnessWorkspace } from "./session.ts";
import messagePerformance from "./message-performance.ts";
import oPet from "./o-pet.ts";
import modelServices from "./model-services.ts";
import prune from "./prune.ts";
import stats, { type StatsPresenter } from "./stats.ts";
import type { ObserveSubagent } from "../subagent/types.ts";
import { createSubagentExtension } from "./subagent.ts";
import systemPrompt, { type SystemPresenter } from "./system-prompt.ts";
import telemetry from "./telemetry.ts";
import thinkingPreferences from "./thinking-preferences.ts";
import usage from "./usage.ts";
import webTools from "./web-tools.ts";
import { registerTelemetry, type TelemetryService } from "../telemetry/service.ts";

type StartupOptions = ToolStartupOptions & Pick<Args, "noPromptTemplates" | "noSkills">;

export interface ExtensionProfile {
	startup?: StartupOptions;
	workspace?: HarnessWorkspace;
}

interface HarnessOptions extends ExtensionProfile {
	factories?: Partial<Record<"auto-title" | "mcp" | "model-services" | "prune" | "stats" | "usage", ExtensionFactory>>;
	tools?: ToolSelectorPresentation;
	approvalPresenter?: ApprovalPresenter;
	approvalStore?: SessionApprovalStore;
	statsPresenter?: StatsPresenter;
	systemPresenter?: SystemPresenter;
	observeSubagent?: ObserveSubagent;
	telemetry?: (pi: ExtensionAPI, service: TelemetryService) => void;
}

/** 工具与遥测在同一个 factory 内装配，每次加载独立创建状态。 */
export function createHarnessExtensions({ startup = {}, workspace = localSession({ enableSkills: !startup.noSkills }), factories = {}, ...bindings }: HarnessOptions): InlineExtension[] {
	return [
		{ name: "message-performance", factory: messagePerformance },
		{ name: "tool-search", builtin: true, factory: toolSearch },
		{ name: "codemode", builtin: true, factory: codemode },
		{ name: "mcp", builtin: true, factory: factories.mcp ?? createModeMcpExtension(workspace.mcp) },
		...(startup.noPromptTemplates ? [] : [{ name: "agents-prompts", factory: (pi: ExtensionAPI) => agentsPrompts(pi, workspace.templates()) }]),
		{ name: "auto-title", factory: factories["auto-title"] ?? autoTitle },
		{ name: WORKSPACE_TOOLS, factory(pi) {
			const service = registerTelemetry(pi, workspace);
			registerWorkspaceTools(pi, workspace.bind(pi), service, bindings.approvalPresenter, bindings.approvalStore);
			createSubagentExtension(workspace, bindings.observeSubagent, bindings.approvalPresenter)(pi, service);
			(bindings.telemetry ?? telemetry)(pi, service);
			webTools(pi, service);
		} },
		{ name: "cmd-slash-tools", factory: createToolsExtension({ ...bindings.tools, startup, loadDefaults: workspace.loadDefaults, platform: workspace.site.platform }) },
		{ name: "codex-speed", factory: codexSpeed },
		{ name: "discord-presence", factory: pi => discordPresence(pi, workspace.site) },
		{ name: "o-pet", factory: oPet },
		{ name: "model-services", factory: factories["model-services"] ?? modelServices },
		{ name: "prune", factory: factories.prune ?? prune },
		{ name: "stats", factory: factories.stats ?? (pi => stats(pi, bindings.statsPresenter, workspace.prompt)) },
		// 技能工具须先读取 SDK 索引，之后才能合成提示词。
		{ name: "system-prompt", factory: pi => systemPrompt(pi, bindings.systemPresenter, workspace.prompt) },
		{ name: "thinking-preferences", factory: thinkingPreferences },
		{ name: "usage", factory: factories.usage ?? usage },
	];
}
