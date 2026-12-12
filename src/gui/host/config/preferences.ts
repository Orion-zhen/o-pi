import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync, userAgentConfigPath } from "../../../harness/workspace/config/loader.ts";
import { readConfigText, replaceConfigFile } from "../../../harness/workspace/config/file.ts";
import { readPreferenceSource } from "../../shared/config/gui-validation.ts";
import type { GuiConfigDocument, GuiPreferences } from "../../shared/config/preferences.ts";

const definition = CONFIG_DEFINITIONS.gui;

export function readGuiDefaults(): GuiPreferences {
	const { $schema: _schema, ...value } = readDefaultJsoncConfigSync<GuiPreferences & { $schema?: string }>(definition);
	return value;
}

/** 原文和生效值来自同一次读取，非法用户配置仍可在界面中修复。 */
export async function readGuiConfig(): Promise<GuiConfigDocument> {
	const path = userAgentConfigPath(definition);
	const defaults = readGuiDefaults();
	const content = await readConfigText(path);
	return content === null ? { path, content, defaults, state: "ready", value: defaults }
		: readPreferenceSource({ path, defaults }, content);
}

export async function saveGuiConfig(original: string | null, content: string): Promise<GuiConfigDocument> {
	const path = userAgentConfigPath(definition);
	const document = readPreferenceSource({ path, defaults: readGuiDefaults() }, content);
	if (document.state === "error") throw new Error(document.message);
	await replaceConfigFile(path, original, content);
	return document;
}
