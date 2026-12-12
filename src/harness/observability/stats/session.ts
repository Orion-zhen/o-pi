import type { WorkspaceSession } from "../../session/workspace-session.ts";
import type { HarnessWorkspace } from "../../session/workspace.ts";
import { collectStatsSnapshot } from "./collector.ts";

export async function sessionStats(session: WorkspaceSession, workspace: HarnessWorkspace) {
	const { sessionManager } = session;
	const system = await session.readSystemPrompt();
	return collectStatsSnapshot({
		sessionId: session.sessionId, sessionFile: sessionManager.persistedFile ?? null,
		warming: { mode: session.settingsManager.getCacheWarmingMode(), ...session.cacheWarmingStatus },
		cwd: workspace.site.cwd({ cwd: session.cwd }), model: session.model, getEntries: () => sessionManager.getEntries(),
		getBranch: () => sessionManager.getBranch(),
		isIdle: () => session.isIdle, getContextUsage: () => session.recovery.getContextUsage(), getSystemPrompt: () => system,
		getSystemPromptOptions: () => session.loadout.promptOptions }, { getAllTools: () => session.loadout.getAllTools(),
		getActiveTools: () => session.loadout.getActiveToolNames(), getThinkingLevel: () => session.thinkingLevel });
}
