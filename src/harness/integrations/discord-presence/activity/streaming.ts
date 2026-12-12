import { visit } from "jsonc-parser";

/** 只接受首个解析错误之前的值。字符串未闭合时解析器会先报告错误，再报告部分值。 */
export function completedTopLevelStringProperty(source: string, property: string): string | undefined {
	let result: string | undefined;
	let validPrefix = true;
	visit(source, {
		onError() { validPrefix = false; },
		onLiteralValue(value: unknown, _offset, _length, _line, _column, path) {
			if (!validPrefix || result !== undefined || typeof value !== "string") return;
			const keys = path();
			if (keys.length === 1 && keys[0] === property) result = value;
		},
	}, { disallowComments: true });
	return result;
}

export function stringProperty(value: unknown, key: string): string | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const candidate = (value as Record<string, unknown>)[key];
	return typeof candidate === "string" && candidate.length > 0 ? candidate : undefined;
}
