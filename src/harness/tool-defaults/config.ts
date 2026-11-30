import { readFile } from "node:fs/promises";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { replaceConfigFile } from "../config/file.ts";
import { isNotFound } from "../config/loader.ts";
import { parseToolSettings, savedToolEntries } from "./settings.ts";

/** 将当前选择写入 Pi 原生字段，默认值解析交给 SDK。 */
export async function saveUserToolDefaults(tools: readonly string[]): Promise<string> {
	const filePath = path.join(getAgentDir(), "settings.json");
	let original: string;
	try {
		original = await readFile(filePath, "utf8");
	} catch (error) {
		if (!isNotFound(error)) throw error;
		original = "";
	}
	const { settings, entries } = parseToolSettings(original);
	await replaceConfigFile(filePath, original, JSON.stringify({ ...settings, defaultTools: savedToolEntries(tools, entries) }, null, 2) + "\n");
	return filePath;
}
