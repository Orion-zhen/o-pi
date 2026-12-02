import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readConfigText, replaceConfigFile } from "../config/file.ts";
import { decodeToolSettings, savedToolEntries } from "./settings.ts";

/** 将当前选择写入 Pi 原生字段，默认值解析交给 SDK。 */
export async function saveUserToolDefaults(tools: readonly string[]): Promise<string> {
	const filePath = path.join(getAgentDir(), "settings.json");
	const original = await readConfigText(filePath);
	const { settings, entries } = decodeToolSettings(original ? JSON.parse(original.replace(/^\uFEFF/, "")) : {});
	const content = JSON.stringify({ ...settings, defaultTools: savedToolEntries(tools, entries) }, null, 2) + "\n";
	await replaceConfigFile(filePath, original, content, { missing: null });
	return filePath;
}
