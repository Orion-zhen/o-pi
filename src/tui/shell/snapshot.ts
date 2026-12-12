import type { WorkspaceSession } from "../../harness/runtime/session/workspace-session.ts";
import { sessionEntryToContextMessages } from "../../harness/session/projection.ts";
import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import { needsToolSearch } from "../../harness/tool-loadout/search.ts";
import { indexedSkills, selectSkills } from "../../harness/skill-context/loader.ts";
import type { ProjectSkillIndex } from "../../harness/skill-context/types.ts";
import { summarizeSessionUsage } from "../../harness/stats/usage.ts";
import { getCodexSpeed } from "../../harness/codex-speed/state.ts";
import type { TuiSkillsSnapshot, TuiToolsSnapshot } from "../types.ts";

/** 在会话和轮次事件中采集用量，避免每次重绘都遍历会话记录。 */
export function collectSessionState(ctx: WorkspaceSession) {
	const { model, sessionManager } = ctx;
	const response = model?.api === "pi-virtual" || model?.api === "pi-messages"
		? sessionManager.buildSessionProjection().messages.findLast((message): message is AssistantMessage =>
			message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted")
		: undefined;
	const routed = model?.api === "pi-virtual" ? response : undefined;
	const billingModel = routed ? ctx.modelRuntime.getModel(routed.provider, routed.model) : model;
	return {
		engine: {
			model,
			codexSpeed: getCodexSpeed(model?.provider, sessionManager.getBranch()),
			routedModel: routed && { provider: routed.provider, id: routed.model, thinkingLevel: routed.thinkingLevel },
			responseModel: response?.responseModel,
		},
		context: ctx.recovery.getContextUsage(),
		usingSubscription: billingModel !== undefined && ctx.modelRuntime.isUsingOAuth(billingModel.provider),
		...summarizeSessionUsage(sessionManager.getEntries()),
	};
}

export function countAvailableProviders(ctx: WorkspaceSession): number {
	return new Set(ctx.modelRuntime.getAvailableSnapshot().map((model) => model.provider)).size;
}

/** 启用子集沿用注册顺序，避免 /tools 切换后列表抖动。 */
export function collectTools({ loadout, sessionManager: session }: WorkspaceSession): TuiToolsSnapshot {
	const tools = loadout.getAllTools();
	const allNames = tools.filter((tool) => tool.exposure !== "hidden").map((tool) => tool.name);
	const active = new Set(loadout.getActiveToolNames());
	if (!needsToolSearch(tools, active, session)) active.delete("tool_search");
	return { allNames, activeNames: allNames.filter((name) => active.has(name)) };
}

export function homeSkillSummary(session: { resources: Pick<WorkspaceSession["resources"], "skills">; settingsManager: Pick<WorkspaceSession["settingsManager"], "isProjectTrusted"> }, project?: ProjectSkillIndex): TuiSkillsSnapshot | undefined {
	const skills = selectSkills(indexedSkills([...session.resources.skills.values()]), session.settingsManager, project);
	if (skills.length) return { totalCount: skills.length, modelInvocableCount: skills.filter(skill => !skill.disableModelInvocation).length };
}

/** 历史补齐和消息时间戳必须使用同一条可见分支。 */
export function collectUserMessages(ctx: WorkspaceSession): UserMessage[] {
	return ctx.sessionManager.buildContextEntries()
		.flatMap(sessionEntryToContextMessages)
		.filter((message): message is UserMessage => message.role === "user");
}
