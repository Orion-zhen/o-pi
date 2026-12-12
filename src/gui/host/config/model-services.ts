import { getApiProviders } from "@earendil-works/pi-ai/compat";
import { defaultModelsPath, parseModelsConfig } from "../../../harness/models/config/loader.ts";
import { hasPiProviderSettings, modelsConfigSchema } from "../../../harness/models/config/schema.ts";
import { readConfigText, replaceConfigFile } from "../../../harness/workspace/config/file.ts";
import type { ModelServicesDocument } from "../../shared/config/model-services.ts";

export async function readModelServices(): Promise<ModelServicesDocument> {
	const path = defaultModelsPath();
	const content = await readConfigText(path);
	return { path, content, schema: modelsConfigSchema, apis: getApiProviders().map(({ api }) => api) };
}

export async function saveModelServices(original: string | null, content: string): Promise<void> {
	const path = defaultModelsPath();
	const { providers } = parseModelsConfig(content, path);
	for (const [id, provider] of Object.entries(providers)) {
		if ((provider.extraBody || provider.dropParams) && !hasPiProviderSettings(provider)) {
			throw new Error(`服务 ${id} 仅配置了 opi 扩展。Pi 需要原生配置字段，可添加 "headers": {}。`);
		}
	}
	await replaceConfigFile(path, original, content);
}
