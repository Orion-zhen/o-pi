import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { applyEdits, modify } from "jsonc-parser";
import { replaceConfigFile } from "../config/file.ts";
import { PROJECT_RESOURCE_MAX_BYTES, projectResourceVersion, readProjectResource } from "../project-resources/text.ts";
import { parseToolSettings, savedToolEntries } from "./settings.ts";

async function readProjectSettings(root: string) {
	const config = path.join(root, ".pi", "settings.json");
	if (!lstatSync(config, { throwIfNoEntry: false })) return { file: config, original: "", entries: undefined, stat: undefined };
	const file = realpathSync.native(config);
	const { bytes, stat } = await readProjectResource(file);
	const original = bytes.toString("utf8");
	const { entries } = parseToolSettings(original);
	return { file, original, entries, stat };
}

export async function readProjectToolDefaults(root: string): Promise<string[] | undefined> {
	return (await readProjectSettings(root)).entries;
}

export async function saveProjectToolDefaults(root: string, tools: readonly string[], signal: AbortSignal): Promise<string[]> {
	const { file, original, entries, stat } = await readProjectSettings(root);
	const saved = savedToolEntries(tools, entries);
	const text = original.replace(/^\uFEFF/, "") || "{}\n";
	const edits = modify(text, ["defaultTools"], saved, { formattingOptions: { insertSpaces: true, tabSize: 2 } });
	const content = (original.startsWith("\uFEFF") ? "\uFEFF" : "") + applyEdits(text, edits);
	if (Buffer.byteLength(content) > PROJECT_RESOURCE_MAX_BYTES) throw new Error(`Workspace resource exceeds 1 MiB: ${file}`);
	await replaceConfigFile(file, stat ? projectResourceVersion(stat) : "", content, {
		readCurrent: target => projectResourceVersion(lstatSync(target, { bigint: true })),
		...(stat && { mode: Number(stat.mode & 0o777n) }), signal,
	});
	return saved;
}
