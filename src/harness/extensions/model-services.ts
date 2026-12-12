import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { defaultModelsPath, ensure_private_config_permissions, loadModelsConfig } from "../model-services/config.ts";
import { applyRequestOptions } from "../model-services/payload.ts";
import { modelOptions } from "../model-services/schema.ts";

/** 为原生 models.json 配置安装会话请求与思考等级增强。 */
export default async function modelServices(pi: ExtensionAPI): Promise<void> {
	const configPath = defaultModelsPath();
	const warning = await ensure_private_config_permissions(configPath);
	if (warning) console.warn(warning);

	const config = await loadModelsConfig(configPath);
	if (!config) return;
	pi.on("before_provider_request", (event, ctx) => {
		const model = ctx.model;
		if (!model) return;
		const provider = config.providers[model.provider];
		if (provider) return applyRequestOptions(event.payload, model, provider);
	});
	pi.on("model_select", (event) => {
		if (event.source === "restore") return;
		const provider = config.providers[event.model.provider];
		if (!provider) return;
		const level = modelOptions(provider, event.model.id).defaultThinkingLevel;
		if (level !== undefined) pi.setThinkingLevel(level);
	});
}
