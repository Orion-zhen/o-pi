import type { KnownClassifierApi, KnownImageApi, ModelType, Provider } from "@earendil-works/pi-ai";
import { getApiProvider, getApiProviders, getClassifierApiProvider, getImagesApiProvider } from "@earendil-works/pi-ai/compat";

export const apiProviders = { chat: getApiProvider, image: getImagesApiProvider, classifier: getClassifierApiProvider };

export class ModelConfigError extends Error {}

type Target = { provider: string; id?: string; api: string };
function required<T>(implementation: T | undefined, type: ModelType, { provider, id, api }: Target): T {
	if (implementation) return implementation;
	const target = id ? `Provider ${provider}, model ${id}` : `Provider ${provider}`;
	throw new ModelConfigError(`${target}: unsupported ${type} API "${api}".`);
}

/** 校验和调用使用同一条路由：优先用服务自己的实现，其余协议交给 SDK 注册表。 */
export const modelApis = {
	chat(base: Provider | undefined, model: Target) {
		if (base?.chatApis?.includes(model.api)) return base;
		return required(apiProviders.chat(model.api), "chat", model);
	},
	image(base: Provider | undefined, model: Target) {
		if (base?.generateImages && base.imageApis?.includes(model.api)) return base.generateImages;
		return required(apiProviders.image(model.api), "image", model).generateImages;
	},
	classifier(base: Provider | undefined, model: Target) {
		if (base?.classify && base.classifierApis?.includes(model.api)) return base.classify;
		return required(apiProviders.classifier(model.api), "classifier", model).classify;
	},
};

// SDK 只提供非聊天协议的单项查询。
const imageApis: KnownImageApi[] = ["openrouter-chat-images", "openrouter-images", "pi-image"];
const classifierApis: KnownClassifierApi[] = ["typesafe-system-one", "cloudflare-workers-ai-system-one", "llama-cpp-classify", "openai-decisions", "pi-decision"];

export function registeredApis() {
	return {
		chat: getApiProviders().map(({ api }) => api),
		image: imageApis,
		classifier: classifierApis,
	};
}
