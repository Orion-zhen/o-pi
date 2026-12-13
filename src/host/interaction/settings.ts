import { readConfigText, replaceConfigFile } from "../../harness/workspace/config/file.ts";
import { CONFIG_DEFINITIONS, parseConfigOverlay, userAgentConfigPath } from "../../harness/workspace/config/loader.ts";
import { configAt } from "../../harness/workspace/config/values.ts";
import type { WorkspaceSession } from "../../harness/session/workspace-session.ts";
import type { SessionAction } from "../../protocol/session-actions.ts";

type Settings = Extract<SessionAction, { action: "settings" }>;

export function applySettings(session: WorkspaceSession, action: Settings) {
	const settings = session.settingsManager.session;
	settings.save(Object.entries(action.changes)
		.filter(([path, value]) => configAt(settings.global, path) !== value)
		.map(([path, value]) => [path.split("."), value]));
	session.applyPreferences();
}

const definition = CONFIG_DEFINITIONS.session;

export function readSettingsFile() {
	return readConfigText(userAgentConfigPath(definition));
}

export async function saveSettingsFile(original: string | null, content: string): Promise<void> {
	const file = userAgentConfigPath(definition);
	parseConfigOverlay(definition, "user", file, content);
	await replaceConfigFile(file, original, content);
}
