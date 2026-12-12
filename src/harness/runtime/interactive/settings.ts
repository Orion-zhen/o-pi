import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { replaceConfigFile } from "../../workspace/config/file.ts";
import type { SessionConfigData } from "../../session/settings/file.ts";
import { DEFAULT_COMPACTION_SETTINGS, type WorkspaceSettings } from "../../session/settings/workspace.ts";
import type { WorkspaceSession } from "../../session/workspace-session.ts";
import type { SessionOperation } from "./actions.ts";

type Settings = Extract<SessionOperation, { action: "settings" }>;

export async function applySettings(session: WorkspaceSession, action: Settings) {
	const settings = session.settingsManager;
	settings.setCompactionEnabled(action.compaction);
	settings.setRetryEnabled(action.retry);
	session.setSteeringMode(action.steering);
	session.setFollowUpMode(action.followUp);
	settings.setImageAutoResize(action.autoResize);
	settings.setBlockImages(action.blockImages);
	session.setCacheWarmingMode(action.cacheWarming);
	await settings.flush();
	await saveCompactionTokens(settings, action);
}

export async function readSettingsFile(): Promise<string> {
	const fullPath = path.join(getAgentDir(), "settings.json");
	try {
		return await readFile(fullPath, "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
		throw error;
	}
}

export async function saveSettingsFile(original: string, content: string): Promise<void> {
	const parsed: unknown = JSON.parse(content);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("设置必须是 JSON 对象。");
	await replaceConfigFile(path.join(getAgentDir(), "settings.json"), original, content);
}

async function saveCompactionTokens(manager: Pick<WorkspaceSettings, "getGlobalSettings" | "reload">, { reserveTokens, keepRecentTokens }: Pick<typeof DEFAULT_COMPACTION_SETTINGS, "reserveTokens" | "keepRecentTokens">): Promise<void> {
	const current = { ...DEFAULT_COMPACTION_SETTINGS, ...manager.getGlobalSettings().compaction };
	if (reserveTokens === current.reserveTokens && keepRecentTokens === current.keepRecentTokens) return;
	const original = await readSettingsFile();
	const config: SessionConfigData = JSON.parse(original);
	config.compaction = { ...config.compaction, reserveTokens, keepRecentTokens };
	await saveSettingsFile(original, JSON.stringify(config, null, 2) + "\n");
	await manager.reload();
}
