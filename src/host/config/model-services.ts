import { dirname } from "node:path";
import { SdkCatalog } from "../../harness/models/catalog/sdk.ts";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { providerModels, sdkProtocols } from "../../harness/models/catalog/configured.ts";
import { registeredApis } from "../../harness/models/catalog/apis.ts";
import { defaultModelsPath, parseModelsConfig } from "../../harness/models/config/loader.ts";
import { hasPiProviderSettings } from "../../harness/models/config/validation.ts";
import { modelsConfigSchema } from "../../harness/models/config/schema.ts";
import { readConfigText, replaceConfigFile } from "../../harness/config/file.ts";
import type { ModelServicesDocument } from "../../protocol/config/model-services.ts";

export async function readModelServices(): Promise<ModelServicesDocument> {
	const path = defaultModelsPath();
	const content = await readConfigText(path);
	const sdk = Object.fromEntries(builtinProviders().map(provider => [provider.id, sdkProtocols(providerModels(provider))]));
	return { path, content, schema: modelsConfigSchema, apis: registeredApis(), sdk };
}

export async function saveModelServices(original: string | null, content: string): Promise<void> {
	const path = defaultModelsPath();
	const { providers } = parseModelsConfig(content, path);
	for (const [id, provider] of Object.entries(providers)) {
		if ((provider.extraBody || provider.dropParams) && !hasPiProviderSettings(provider)) {
			throw new Error(`服务 ${id} 仅配置了 opi 扩展。Pi 需要原生配置字段，可添加 "headers": {}。`);
		}
	}
	await new SdkCatalog(dirname(path)).validate(providers);
	await replaceConfigFile(path, original, content);
}
