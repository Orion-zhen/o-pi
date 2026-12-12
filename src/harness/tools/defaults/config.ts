import path from "node:path";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { readConfigText, replaceConfigFile } from "../../workspace/config/file.ts";
import { decodeToolSettings, savedToolEntries } from "./settings.ts";

/** 仅替换用户设置中的默认工具，保留其他字段和显式搜索策略。 */
export async function saveUserToolDefaults(tools: readonly string[]): Promise<string> {
	const filePath = path.join(getAgentDir(), "settings.json");
	const original = await readConfigText(filePath);
	const { settings, entries } = decodeToolSettings(original ? JSON.parse(original.replace(/^\uFEFF/, "")) : {});
	const content = JSON.stringify({ ...settings, defaultTools: savedToolEntries(tools, entries) }, null, 2) + "\n";
	await replaceConfigFile(filePath, original, content, { missing: null });
	return filePath;
}
