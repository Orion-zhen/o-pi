import { readFile } from "node:fs/promises";
import { getApiProviders } from "@earendil-works/pi-ai/compat";
import { defaultModelsPath, parseModelsConfig } from "../../../harness/model-services/config.ts";
import { modelsConfigSchema } from "../../../harness/model-services/schema.ts";
import { isNotFound } from "../../../harness/config/loader.ts";
import { replaceConfigFile } from "../../../harness/config/file.ts";
import type { ModelServicesDocument } from "../../shared/config/model-services.ts";

export async function readModelServices(): Promise<ModelServicesDocument> {
	const path = defaultModelsPath();
	let content: string;
	try { content = await readFile(path, "utf8"); }
	catch (error) { if (isNotFound(error)) content = ""; else throw error; }
	return { path, content, schema: modelsConfigSchema, apis: getApiProviders().map(({ api }) => api) };
}

export async function saveModelServices(original: string, content: string): Promise<void> {
	const path = defaultModelsPath();
	parseModelsConfig(content, path);
	await replaceConfigFile(path, original, content);
}
