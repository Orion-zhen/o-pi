function stripJsonComments(input: string): string {
	return input
		.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/g, (m) => (m[0] === '"' ? m : ""))
		.replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (m, tail) => tail ?? (m[0] === '"' ? m : ""));
}

export type ConfigObject = Record<string, unknown>;
export type ModelsDocument = ConfigObject & { providers: Record<string, ConfigObject> };
export type ConfigPath = (string | number)[];

export const emptyModelsDocument = '{\n\t"providers": {}\n}\n';

export function configObject(value: unknown): value is ConfigObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isModelsDocument(value: unknown): value is ModelsDocument {
	return configObject(value) && configObject(value.providers) && Object.values(value.providers).every(configObject);
}

export function parseModelsDocument(content: string): ModelsDocument {
	let value: unknown;
	try { value = JSON.parse(stripJsonComments(content.replace(/^\uFEFF/, ""))); }
	catch { throw new Error("models.json 语法错误，只支持 // 行注释和尾逗号"); }
	if (!isModelsDocument(value)) throw new Error("providers 必须是服务对象集合");
	return value;
}
