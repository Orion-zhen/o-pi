import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { applyEdits, modify } from "jsonc-parser";
import { lockSync } from "proper-lockfile";
import { isRecord } from "../../platform/record.ts";
import { writeConfigFileSync } from "../../workspace/config/file.ts";
import { isNotFound, parseConfigOverlay, userAgentConfigPath, type ConfigDefinition } from "../../workspace/config/loader.ts";
import { equalConfigValues } from "../../workspace/config/values.ts";

export function readText(path: string) {
	try { return readFileSync(path, "utf8"); }
	catch (error) { if (!isNotFound(error)) throw error; }
}

export function locked<T>(path: string, action: () => T) {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	for (let attempt = 1; ; attempt++) {
		let release;
		try { release = lockSync(path, { realpath: false }); }
		catch (error) {
			if (attempt >= 10 || !isRecord(error) || error.code !== "ELOCKED") throw error;
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
			continue;
		}
		try { return action(); } finally { release(); }
	}
}

export type ConfigEdit = [path: string[], value: unknown];

/** 锁内重读，只修改指定字段。恢复出厂值时移除覆盖，保留其余字段与注释。 */
export function editUserConfig(definition: ConfigDefinition, defaults: object, changes: (current: Record<string, unknown>) => ConfigEdit[]) {
	const file = userAgentConfigPath(definition);
	return locked(file, () => {
		const original = readText(file) ?? "{}\n";
		const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
		let text = original.slice(bom.length);
		const parse = () => parseConfigOverlay(definition, "user", file, text);
		const current = parse();
		for (const [path, value] of changes(current)) {
			const at = (data: object) => path.reduce<unknown>((node, key) => isRecord(node) ? node[key] : undefined, data);
			const override = equalConfigValues(value, at(defaults)) ? undefined : value;
			if (equalConfigValues(override, at(current))) continue;
			text = applyEdits(text, modify(text, path, override, { formattingOptions: { insertSpaces: false, tabSize: 4 } }));
		}
		const result = parse();
		if (bom + text !== original) writeConfigFileSync(file, bom + text);
		return result;
	});
}
