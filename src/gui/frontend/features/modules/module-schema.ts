import { isRecord } from "../../../../harness/platform/record.ts";

export interface ModuleConfigChoice { value: string; label: string }
export interface ModuleConfigField {
	type: "string" | "boolean" | "integer" | "number" | "array";
	title?: string;
	nullable?: boolean;
	minimum?: number;
	maximum?: number;
	minLength?: number;
	maxLength?: number;
	choices?: ModuleConfigChoice[];
}

export function displayField(fields: Record<string, ModuleConfigField>, path: string) {
	const field = fields[path];
	if (!field?.title) throw new Error(`设置字段缺少 schema 标题: ${path}`);
	return { ...field, title: field.title };
}

function schemaChoices(node: unknown): ModuleConfigChoice[] | undefined {
	if (!isRecord(node)) return;
	if (Array.isArray(node.enum) && node.enum.every((value: unknown) => typeof value === "string")) {
		return node.enum.map((value) => ({ value, label: value }));
	}
	if (Array.isArray(node.oneOf) && node.oneOf.every((choice: unknown): choice is { const: string; title?: string } =>
		isRecord(choice) && typeof choice.const === "string" && (choice.title === undefined || typeof choice.title === "string"))) {
		return node.oneOf.map(({ const: value, title }) => ({ value, label: title ?? value }));
	}
}

/** 只收集表单使用的固定属性。allOf 先提供基础字段，本地节点可覆盖其标题。 */
export function moduleConfigFields(schema: Record<string, unknown>): Record<string, ModuleConfigField> {
	const fields: Record<string, ModuleConfigField> = {};
	function visit(node: unknown, path: string) {
		if (!isRecord(node)) return;
		if (typeof node.$ref === "string") {
			let target: unknown = schema;
			for (const key of node.$ref.slice(2).split("/")) {
				if (!isRecord(target)) return;
				target = target[key.replaceAll("~1", "/").replaceAll("~0", "~")];
			}
			visit(target, path);
			return;
		}
		if (Array.isArray(node.allOf)) for (const part of node.allOf) visit(part, path);
		const variants = Array.isArray(node.anyOf) ? node.anyOf.filter(isRecord) : [node];
		const definition = variants.find((variant) => variant.type !== "null");
		if (!definition) return;
		const types = Array.isArray(definition.type) ? definition.type : [definition.type];
		const choices = schemaChoices(definition.type === "array" ? definition.items : definition);
		const type = types.find((type) => type !== "null") ?? (choices && "string");
		if (type === "string" || type === "boolean" || type === "integer" || type === "number" || type === "array") {
			const field: ModuleConfigField = { type };
			if (choices) field.choices = choices;
			if (types.includes("null") || variants.some((variant) => variant.type === "null")) field.nullable = true;
			for (const key of ["minimum", "maximum", "minLength", "maxLength"] as const) {
				if (typeof definition[key] === "number") field[key] = definition[key];
			}
			fields[path] = field;
		}
		const field = fields[path];
		if (field && typeof node.title === "string") field.title = node.title;
		if (isRecord(node.properties)) for (const [key, value] of Object.entries(node.properties)) visit(value, path ? `${path}.${key}` : key);
	}
	visit(schema, "");
	return fields;
}
