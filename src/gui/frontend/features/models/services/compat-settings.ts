import type { ProviderCompat } from "@earendil-works/pi-ai/providers/compat-schema";
import { mergeCompat } from "../../../../../harness/models/config/compat.ts";
import type { DraftProvider, DraftChat } from "./model-settings.ts";
import { thinkingCapabilities } from "./thinking-capabilities.ts";

// SDK 未导出兼容默认值解析器。只镜像设置所需字段，并用实际请求测试校验。
function detectedServiceCompat(provider: string, baseUrl: string): ProviderCompat {
	const zai = provider === "zai" || provider === "zai-coding-cn" || baseUrl.includes("api.z.ai") || baseUrl.includes("open.bigmodel.cn");
	const together = provider === "together" || baseUrl.includes("api.together.ai") || baseUrl.includes("api.together.xyz");
	const moonshot = provider === "moonshotai" || provider === "moonshotai-cn" || baseUrl.includes("api.moonshot.");
	const openrouter = provider === "openrouter" || baseUrl.includes("openrouter.ai");
	const workers = provider === "cloudflare-workers-ai" || baseUrl.includes("api.cloudflare.com");
	const gateway = provider === "cloudflare-ai-gateway" || baseUrl.includes("gateway.ai.cloudflare.com");
	const nvidia = provider === "nvidia" || baseUrl.includes("integrate.api.nvidia.com");
	const antLing = provider === "ant-ling" || baseUrl.includes("api.ant-ling.com");
	const cerebras = provider === "cerebras" || baseUrl.includes("cerebras.ai");
	const deepseek = provider === "deepseek" || baseUrl.toLowerCase().includes("deepseek.com");
	const grok = provider === "xai" || baseUrl.includes("api.x.ai");
	const chutes = baseUrl.includes("chutes.ai");
	const nonStandard = nvidia || cerebras || grok || together || chutes || deepseek || zai || moonshot
		|| provider === "opencode" || baseUrl.includes("opencode.ai") || workers || gateway || antLing;
	return {
		thinkingFormat: deepseek || antLing ? "deepseek" : zai ? "zai" : together ? "together" : openrouter ? "openrouter" : "openai",
		maxTokensField: chutes || deepseek || moonshot || gateway || together || nvidia || antLing || zai ? "max_tokens" : "max_completion_tokens",
		supportsDeveloperRole: provider === "openai" || baseUrl.includes("api.openai.com"),
		supportsStore: !nonStandard,
		supportsReasoningEffort: !grok && !zai && !moonshot && !together && !gateway && !nvidia && !antLing,
	};
}

export type ServiceCompatSettings = ReturnType<typeof serviceCompatSettings>;

export function serviceCompatSettings(providerId: string, provider: DraftProvider, api: string | undefined, definition?: DraftChat) {
	let defaults: ProviderCompat = {};
	if (api === "openai-completions") defaults = detectedServiceCompat(providerId, definition?.baseUrl ?? provider.baseUrl ?? "");
	if (api === "openai-responses") defaults = { supportsDeveloperRole: true, supportsReasoningEffort: false };
	if (definition) defaults = mergeCompat(defaults, provider.compat);
	const own = (definition ?? provider).compat ?? {};
	const effective = mergeCompat(defaults, own);
	const completions = api === "openai-completions";
	const templateKey: "chatTemplateKwargs" | "chatTemplateArgs" | undefined = !completions ? undefined : effective.thinkingFormat === "chat-template" ? "chatTemplateKwargs"
		: effective.thinkingFormat === "baseten" ? "chatTemplateArgs" : undefined;
	const capabilities = api === "openai-completions" || api === "openai-responses" ? thinkingCapabilities(api, providerId, effective) : undefined;
	return { api, own, defaults, templateKey, capabilities };
}
