import { readConfigText, replaceConfigFile } from "../../workspace/config/file.ts";
import { CONFIG_DEFINITIONS, parseConfigOverlay, userAgentConfigPath } from "../../workspace/config/loader.ts";
import type { ConfigEdit } from "../../session/settings/file.ts";
import type { WorkspaceSession } from "../../session/workspace-session.ts";
import type { SessionOperation } from "./actions.ts";

type Settings = Extract<SessionOperation, { action: "settings" }>;

export function applySettings(session: WorkspaceSession, action: Settings) {
	const settings = session.settingsManager;
	const current = settings.session.global;
	const { compaction } = current;
	const changes: ConfigEdit[] = [];
	function change(path: string, before: unknown, after: unknown) {
		if (before !== after) changes.push([path.split("."), after]);
	}
	change("steering_mode", current.steering_mode, action.steering);
	change("follow_up_mode", current.follow_up_mode, action.followUp);
	change("cache_warming", current.cache_warming, action.cacheWarming);
	change("images.auto_resize", current.images.auto_resize, action.autoResize);
	change("images.block_images", current.images.block_images, action.blockImages);
	change("compaction.enabled", compaction.enabled, action.compaction);
	change("compaction.reserve_tokens", compaction.reserve_tokens, action.reserveTokens);
	change("compaction.keep_recent_tokens", compaction.keep_recent_tokens, action.keepRecentTokens);
	settings.session.save(changes);
	session.applyPreferences();
}

const definition = CONFIG_DEFINITIONS.session;

export async function readSettingsFile(): Promise<string> {
	return await readConfigText(userAgentConfigPath(definition)) ?? "";
}

export async function saveSettingsFile(original: string, content: string): Promise<void> {
	const file = userAgentConfigPath(definition);
	parseConfigOverlay(definition, "user", file, content);
	await replaceConfigFile(file, original, content);
}
