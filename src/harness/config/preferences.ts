import { applyEdits, modify } from "jsonc-parser";
import { readConfigTextSync, withConfigFileLock, writeConfigFileSync } from "./file.ts";
import { parseConfigOverlay, projectConfigPath, readDefaultJsoncConfigSync, userAgentConfigPath, type ConfigDefinition } from "./loader.ts";
import { configAt, equalConfigValues, mergeConfigValues } from "./values.ts";

type ConfigEdit = [path: string[], value: unknown];

/** 锁内重读，只修改指定字段。恢复出厂值时移除覆盖，保留其余字段与注释。 */
export function editUserConfig(definition: ConfigDefinition, defaults: object, changes: (current: Record<string, unknown>) => ConfigEdit[]) {
	const file = userAgentConfigPath(definition);
	return withConfigFileLock(file, 0o700, () => {
		const original = readConfigTextSync(file) ?? "{}\n";
		const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
		let text = original.slice(bom.length);
		const parse = () => parseConfigOverlay(definition, "user", file, text);
		const current = parse();
		for (const [path, value] of changes(current)) {
			const override = equalConfigValues(value, configAt(defaults, path)) ? undefined : value;
			if (equalConfigValues(override, configAt(current, path))) continue;
			text = applyEdits(text, modify(text, path, override, { formattingOptions: { insertSpaces: false, tabSize: 4 } }));
		}
		const result = parse();
		if (bom + text !== original) writeConfigFileSync(file, bom + text);
		return result;
	});
}

export class Preferences<T extends object> {
	readonly defaults: T;
	user: Partial<T> = {};
	global: T;
	project: Partial<T> = {};
	value: T;

	constructor(private definition: ConfigDefinition) {
		this.defaults = readDefaultJsoncConfigSync<T>(definition);
		this.value = this.global = this.defaults;
	}

	prepare(projectRoot?: string) {
		const read = (scope: "user" | "project", file: string) => {
			const text = readConfigTextSync(file);
			return text === null ? {} : parseConfigOverlay(this.definition, scope, file, text);
		};
		const user = read("user", userAgentConfigPath(this.definition));
		const project = projectRoot !== undefined && this.definition.project
			? read("project", projectConfigPath(projectRoot, this.definition)) : {};
		return () => {
			this.project = project as Partial<T>;
			this.merge(user);
		};
	}

	save(changes: ConfigEdit[]) {
		if (changes.length) this.merge(editUserConfig(this.definition, this.defaults, () => changes));
	}

	private merge(user: object) {
		this.user = user as Partial<T>;
		this.global = mergeConfigValues(this.defaults, user) as T;
		this.value = mergeConfigValues(this.global, this.project) as T;
	}
}
