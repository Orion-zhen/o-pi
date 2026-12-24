import { lstatSync, realpathSync } from "node:fs";
import { CONFIG_DEFINITIONS, projectConfigPath } from "../../config/loader.ts";
import { applyEdits, modify } from "jsonc-parser";
import { parseConfigObject } from "../../config/jsonc.ts";
import { replaceConfigFile } from "../../config/file.ts";
import { PROJECT_RESOURCE_MAX_BYTES, projectResourceVersion, readProjectResource } from "../../workspace/resources/text.ts";
import { isStringArray } from "../../platform/record.ts";
import { manualToolNames } from "./entries.ts";

async function readProjectSettings(root: string) {
	const config = projectConfigPath(root, CONFIG_DEFINITIONS.tools);
	if (!lstatSync(config, { throwIfNoEntry: false })) return { file: config, bom: "", text: "{}\n", entries: undefined, stat: undefined };
	const file = realpathSync.native(config);
	const { bytes, stat } = await readProjectResource(file);
	const original = bytes.toString("utf8");
	const { value, syntaxErrors } = parseConfigObject(original);
	const error = syntaxErrors[0];
	if (error) throw new Error(`tools.jsonc: ${error.error} @${error.offset}`);
	if (!value) throw new Error("tools.jsonc must be an object.");
	const entries = value.default_tools;
	if (entries !== undefined && !isStringArray(entries)) throw new Error("tools.jsonc: default_tools must be an array of strings.");
	const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
	return { file, bom, text: original.slice(bom.length), entries, stat };
}

export async function readProjectToolDefaults(root: string): Promise<string[] | undefined> {
	return (await readProjectSettings(root)).entries;
}

export async function saveProjectToolDefaults(root: string, tools: readonly string[], signal: AbortSignal): Promise<string[]> {
	const { file, bom, text, stat } = await readProjectSettings(root);
	const saved = manualToolNames(tools);
	const edits = modify(text, ["default_tools"], saved, { formattingOptions: { insertSpaces: true, tabSize: 2 } });
	const content = bom + applyEdits(text, edits);
	if (Buffer.byteLength(content) > PROJECT_RESOURCE_MAX_BYTES) throw new Error(`Workspace resource exceeds 1 MiB: ${file}`);
	await replaceConfigFile(file, stat ? projectResourceVersion(stat) : null, content, {
		readCurrent: target => projectResourceVersion(lstatSync(target, { bigint: true })),
		...(stat && { mode: Number(stat.mode & 0o777n) }), signal,
	});
	return saved;
}
