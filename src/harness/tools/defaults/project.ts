import { lstatSync, realpathSync } from "node:fs";
import { CONFIG_DEFINITIONS, projectConfigPath } from "../../config/loader.ts";
import { applyEdits, modify, parse, printParseErrorCode, type ParseError } from "jsonc-parser";
import { isRecord } from "../../platform/record.ts";
import { replaceConfigFile } from "../../config/file.ts";
import { PROJECT_RESOURCE_MAX_BYTES, projectResourceVersion, readProjectResource } from "../../workspace/resources/text.ts";
import { savedToolEntries, toolEntries } from "./entries.ts";

const emptySettings = "{}\n";

async function readProjectSettings(root: string) {
	const config = projectConfigPath(root, CONFIG_DEFINITIONS.tools);
	if (!lstatSync(config, { throwIfNoEntry: false })) return { file: config, bom: "", text: emptySettings, entries: undefined, stat: undefined };
	const file = realpathSync.native(config);
	const { bytes, stat } = await readProjectResource(file);
	const original = bytes.toString("utf8");
	const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
	const text = original.slice(bom.length) || emptySettings;
	const errors: ParseError[] = [];
	const settings: unknown = parse(text, errors, { allowTrailingComma: true });
	const error = errors[0];
	if (error) throw new Error(`tools.jsonc: ${printParseErrorCode(error.error)} @${error.offset}`);
	if (!isRecord(settings)) throw new Error("tools.jsonc must be an object.");
	return { file, bom, text, entries: toolEntries(settings.default_tools), stat };
}

export async function readProjectToolDefaults(root: string): Promise<string[] | undefined> {
	return (await readProjectSettings(root)).entries;
}

export async function saveProjectToolDefaults(root: string, tools: readonly string[], signal: AbortSignal): Promise<string[]> {
	const { file, bom, text, entries, stat } = await readProjectSettings(root);
	const saved = savedToolEntries(tools, entries);
	const edits = modify(text, ["default_tools"], saved, { formattingOptions: { insertSpaces: true, tabSize: 2 } });
	const content = bom + applyEdits(text, edits);
	if (Buffer.byteLength(content) > PROJECT_RESOURCE_MAX_BYTES) throw new Error(`Workspace resource exceeds 1 MiB: ${file}`);
	await replaceConfigFile(file, stat ? projectResourceVersion(stat) : null, content, {
		readCurrent: target => projectResourceVersion(lstatSync(target, { bigint: true })),
		...(stat && { mode: Number(stat.mode & 0o777n) }), signal,
	});
	return saved;
}
