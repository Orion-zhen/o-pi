import { getApiProviders } from "@earendil-works/pi-ai/compat";
import { defaultModelsPath, parseModelsConfig } from "../../../harness/models/config/loader.ts";
import { modelsConfigSchema } from "../../../harness/models/config/schema.ts";
import { readConfigText, replaceConfigFile } from "../../../harness/workspace/config/file.ts";
import type { ModelServicesDocument } from "../../shared/config/model-services.ts";

export async function readModelServices(): Promise<ModelServicesDocument> {
	const path = defaultModelsPath();
	const content = await readConfigText(path);
	return { path, content, schema: modelsConfigSchema, apis: getApiProviders().map(({ api }) => api) };
}

export async function saveModelServices(original: string | null, content: string): Promise<void> {
	const path = defaultModelsPath();
	parseModelsConfig(content, path);
	await replaceConfigFile(path, original, content, { missing: null });
}
