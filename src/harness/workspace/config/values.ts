import { isRecord } from "../../platform/record.ts";

export function configAt(value: unknown, path: string | readonly string[]): unknown {
	for (const key of typeof path === "string" ? path.split(".") : path) {
		if (!isRecord(value)) return undefined;
		value = value[key];
	}
	return value;
}

/** 深度合并 JSON 对象，数组和标量由覆盖值替换。 */
export function mergeConfigValues(base: unknown, overlay: unknown): unknown {
	if (!isRecord(base) || !isRecord(overlay)) return structuredClone(overlay);
	const merged = { ...base, ...overlay };
	for (const key of Object.keys(merged)) {
		merged[key] = Object.hasOwn(base, key) && Object.hasOwn(overlay, key)
			? mergeConfigValues(base[key], overlay[key])
			: structuredClone(merged[key]);
	}
	return merged;
}

/** 比较配置值，忽略对象键顺序，保留数组顺序。 */
export function equalConfigValues(left: unknown, right: unknown): boolean {
	if (left === right) return true;
	if (Array.isArray(left) && Array.isArray(right)) {
		return left.length === right.length && left.every((value, index) => equalConfigValues(value, right[index]));
	}
	if (!isRecord(left) || !isRecord(right)) return false;
	const keys = Object.keys(left);
	return keys.length === Object.keys(right).length
		&& keys.every((key) => Object.hasOwn(right, key) && equalConfigValues(left[key], right[key]));
}
