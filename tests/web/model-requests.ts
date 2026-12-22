import assert from "node:assert/strict";
import { createModels } from "@earendil-works/pi-ai";
import { configuredProvider } from "../../src/harness/models/catalog/provider.ts";
import { streamSessionModel } from "../../src/harness/models/requests/stream.ts";
import { initializeApplication } from "../../src/harness/runtime/initialize.ts";

// 每个运行时在独立进程中初始化，避免修改 Vitest 自身的网络环境。
await initializeApplication();
const models = createModels();
models.setProvider(configuredProvider("fixture", {
	api: "openai-completions", apiKey: "fixture", baseUrl: "http://model.invalid", models: [{ id: "test" }],
}, undefined).provider);
const model = models.getModel("fixture", "test");
if (!model) throw new Error("缺少测试模型");

const direct = process.argv[2];
if (!direct) throw new Error("缺少直连地址");
for (const [baseUrl, expected] of [
	["https://model.invalid", "error"],
	["http://model.invalid/timeout", "error"],
	["http://model.invalid/drop", "error"],
	["http://model.invalid/cancel", "aborted"],
	[direct, "stop"],
] as const) {
	const controller = new AbortController();
	const stream = streamSessionModel(models, { ...model, baseUrl }, { messages: [{ role: "user", content: "test", timestamp: 0 }] },
		{ maxRetries: 0, timeoutMs: baseUrl.endsWith("/timeout") ? 300 : 3000, signal: controller.signal });
	for await (const event of stream) {
		if (event.type !== "text_delta") continue;
		if (baseUrl.endsWith("/drop")) process.stdout.write(event.delta);
		if (expected === "aborted") controller.abort();
	}
	const result = await stream.result();
	assert.equal(result.stopReason, expected, baseUrl);
	if (baseUrl.endsWith("/timeout")) assert.match(result.errorMessage ?? "", /timed out/i);
	if (baseUrl.endsWith("/drop")) {
		const [first] = result.content;
		assert.equal(first?.type, "text");
		assert.equal(first.text, "first");
	}
}
