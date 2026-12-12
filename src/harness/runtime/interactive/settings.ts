import { readConfigText, replaceConfigFile } from "../../workspace/config/file.ts";
import { CONFIG_DEFINITIONS, parseConfigOverlay, userAgentConfigPath } from "../../workspace/config/loader.ts";
import { configAt } from "../../workspace/config/values.ts";
import type { WorkspaceSession } from "../../session/workspace-session.ts";
import type { SessionOperation } from "./actions.ts";

type Settings = Extract<SessionOperation, { action: "settings" }>;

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
