import type { Model } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { afterEach, expect, it, vi } from "vitest";
import { providerSettingsView } from "../../../../../../src/gui/frontend/features/models/services/settings-view.ts";

afterEach(() => vi.restoreAllMocks());

it.each([
	["local", "http://localhost:8080/v1"],
	["openai", "https://proxy.test/v1"],
	["local", "https://api.deepseek.com/v1"],
	["zai-coding-cn", "https://proxy.test/v1"],
	["local", "https://api.together.xyz/v1"],
	["local", "https://api.moonshot.cn/v1"],
	["local", "https://integrate.api.nvidia.com/v1"],
	["cerebras", "https://proxy.test/v1"],
	["xai", "https://proxy.test/v1"],
	["local", "https://chutes.ai/v1"],
	["opencode", "https://proxy.test/v1"],
	["cloudflare-workers-ai", "https://proxy.test/v1"],
	["local", "https://gateway.ai.cloudflare.com/v1"],
	["ant-ling", "https://proxy.test/v1"],
	["local", "https://openrouter.ai/api/v1"],
])("%s %s 的服务表单默认值与 SDK 实际请求一致", async (provider, baseUrl) => {
	const model: Model<"openai-completions"> = {
		provider, baseUrl, id: "m", name: "m", api: "openai-completions", reasoning: true, input: ["text"],
		contextWindow: 128000, maxTokens: 16384, thinkingLevelMap: { high: "high" },
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
	const { defaults } = providerSettingsView(provider, { api: model.api, baseUrl }, undefined).compat;
	const requests: unknown[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
		requests.push(JSON.parse(String(init?.body)));
		return new Response('{"error":"stop"}', { status: 400 });
	});
	for (const current of [model, { ...model, compat: defaults }]) {
		for await (const _event of streamSimple(current, normalizeContext({ systemPrompt: "system", messages: [{ role: "user", content: "hello", timestamp: 0 }] }), {
			apiKey: "test", reasoning: "high", maxTokens: 512,
		})) {}
	}
	expect(requests).toHaveLength(2);
	expect(requests[1]).toEqual(requests[0]);
});
