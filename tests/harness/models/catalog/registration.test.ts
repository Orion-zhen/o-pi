import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { assert, expect, it, vi } from "vitest";
import type { ModelsConfig } from "../../../../src/harness/models/config/schema.ts";
import { WorkspaceModels } from "../../../../src/harness/models/workspace-models.ts";
import { fixtureModels, loadProvider, providerConfig, saveModelService } from "../fixtures.ts";
import { useModelServicesTestSetup } from "../test-support.ts";

const temp = useModelServicesTestSetup();

it("首次启动使用内置目录，写入带 BOM 的示例配置后重载自定义模型", async ({ signal }) => {
	const runtime = await fixtureModels(temp.path);
	expect(runtime.getModel("anthropic", "claude-sonnet-4-6")).toBeDefined();
	expect(runtime.getModel("llama-cpp", "gemma4-31b-it")).toBeUndefined();
	const example = await readFile("configs/models.example.jsonc", "utf8");
	await writeFile(path.join(temp.path, "models.json"), "\uFEFF" + example, { mode: 0o600 });
	await runtime.reload(signal);
	expect(runtime.getError()).toBeUndefined();
	expect(runtime.getModel("llama-cpp", "gemma4-31b-it")).toMatchObject({ api: "openai-completions", compat: { thinkingFormat: "chat-template" } });
	expect(runtime.getModel("responses-demo", "reasoning-model")?.api).toBe("openai-responses");
});

it("重载跳过无效配置和构建失败的服务，内置模型不再应用失败服务的请求覆盖", async ({ signal }) => {
	const file = path.join(temp.path, "models.json");
	let published: ModelsConfig | undefined;
	const runtime = new WorkspaceModels(temp.path, config => { published = config; });
	const extraBody = { metadata: { user_id: "invalid" } };
	await writeFile(file, JSON.stringify({ providers: { anthropic: { extraBody }, broken: providerConfig() } }), { mode: 0o600 });
	await runtime.reload(signal);
	expect(runtime.getModel("broken", "m")).toBeDefined();
	const gateway = providerConfig();
	await writeFile(file, JSON.stringify({ providers: {
		anthropic: { oauth: "radius", extraBody }, broken: { models: [{ id: "m" }], extraBody }, gateway,
	} }));
	await runtime.reload(signal);
	const model = runtime.getModel("anthropic", "claude-sonnet-4-6");
	if (!model) throw new Error("内置模型丢失");
	const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 400 }));
	await runtime.stream(model, { messages: [{ role: "user", content: "test", timestamp: 0 }] }, { apiKey: "fixture" }).result();
	expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).not.toHaveProperty("metadata.user_id", "invalid");
	expect(runtime.getModel("broken", "m")).toBeUndefined();
	expect(runtime.getModel("gateway", "m")).toBeDefined();
	expect(published?.providers).toEqual({ gateway });
	expect(runtime.getError()).toMatch(/anthropic.*baseUrl/);
	expect(runtime.getError()).toMatch(/broken.*api/);
});

it("分类和图片定义只继承同类型、同 ID 的内置协议与地址", async ({ signal }) => {
	const runtime = await fixtureModels(temp.path);
	const service = "openrouter";
	const image = runtime.collection.getModelsOfType("image", service)[0];
	const classifier = runtime.collection.getModelsOfType("classifier", service)[0];
	assert(image && classifier);
	await saveModelService(temp.path, {
		api: "openai-completions", compat: { supportsStore: false, imageInput: "assets", sendImageOptInHeader: true },
		models: [
			{ id: image.id, type: "image" },
			{ id: classifier.id, type: "classifier", contextWindow: 1024, compat: { imageInput: "images" } },
		],
		classifierModelOverrides: { [classifier.id]: { compat: { sendImageOptInHeader: false } } },
	}, service);
	await runtime.reload(signal);
	expect(runtime.getError()).toBeUndefined();
	expect(runtime.collection.getModelOfType("image", service, image.id)).toMatchObject({
		api: image.api, baseUrl: image.baseUrl, input: ["text"], output: ["image"],
	});
	const judge = runtime.collection.getModelOfType("classifier", service, classifier.id);
	expect(judge).toMatchObject({ api: classifier.api, baseUrl: classifier.baseUrl, contextWindow: 1024 });
	expect(judge?.compat).toEqual({ imageInput: "images", sendImageOptInHeader: false });
});

it("模型覆盖只改指定的路由、模板参数和图片尺寸，保留其他层的设置", async () => {
	const { runtime } = await loadProvider(temp.path, {
		compat: { openRouterRouting: { allow_fallbacks: false }, chatTemplateKwargs: { language: "zh", mode: "plain" } },
		models: [{
			id: "m",
			compat: { openRouterRouting: { require_parameters: true }, chatTemplateKwargs: { mode: "verbose" } },
			inputLimits: { images: { maxPerMessage: 2, resize: { maxWidth: 800, maxHeight: 600 } } },
		}],
		modelOverrides: { m: {
			compat: { chatTemplateKwargs: { mode: "short" } },
			inputLimits: { images: { resize: { maxWidth: 640 } } },
		} },
	});
	expect(runtime.getModel("gateway", "m")).toMatchObject({
		compat: {
			openRouterRouting: { allow_fallbacks: false, require_parameters: true },
			chatTemplateKwargs: { language: "zh", mode: "short" },
		},
		inputLimits: { images: { maxPerMessage: 2, resize: { maxWidth: 640, maxHeight: 600 } } },
	});
});
