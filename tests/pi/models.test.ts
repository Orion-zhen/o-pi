import { writeFile } from "node:fs/promises";
import type { IncomingHttpHeaders } from "node:http";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { assert, expect, it, onTestFinished } from "vitest";
import { editJsonc } from "../../src/gui/frontend/forms/config-text.ts";
import { readModelServices, saveModelServices } from "../../src/host/config/model-services.ts";
import { parseModelsDocument } from "../../src/harness/models/config/document.ts";
import { fixtureModels } from "../harness/models/fixtures.ts";
import { preserveEnv } from "../helpers/lifecycle.ts";
import { startModelServer } from "../helpers/model-server.ts";
import { AuthStorage } from "./upstream.ts";
import { usePiWorkspace } from "./workspace.ts";

const workspace = usePiWorkspace();
preserveEnv("OPI_TEST_MODEL_KEY");

it("models.json: 两端解析相同的模型、覆盖项和认证引用，opi 编辑后 Pi 可重载", async () => {
	process.env.OPI_TEST_MODEL_KEY = "fixture";
	const gateway = {
		api: "openai-completions", baseUrl: "https://example.test/v1", apiKey: "${OPI_TEST_MODEL_KEY}",
		headers: { "X-Key": "$OPI_TEST_MODEL_KEY" }, compat: { supportsStore: false },
		models: [
			{ type: "image", id: "chat", api: "pi-image", inputLimits: { images: { maxPerMessage: 2 } } },
			{ type: "classifier", id: "chat", api: "typesafe-system-one", contextWindow: 1024, compat: { imageInput: "assets" } },
			{ type: "chat", id: "chat", reasoning: true, input: ["text", "image"], maxTokens: 1024 }, { id: "basic" },
		],
		imageModelOverrides: { chat: { name: "绘图", cost: { imageOutput: 12 }, output: ["text", "image"] } },
		classifierModelOverrides: { chat: { name: "分类", contextWindow: 2048, compat: { sendImageOptInHeader: false } } },
		modelOverrides: { chat: { name: "测试模型", maxTokens: 4096, samplingParams: { temperature: 0.3 } } },
	};
	const source = `{\n// Pi\n"providers": {"gateway": ${JSON.stringify(gateway)}}, "future": true,\n}`;
	await writeFile(join(workspace.agentDir, "models.json"), source, { mode: 0o600 });
	const pi = await ModelRuntime.create({ refreshOnCreate: false });
	const opi = await fixtureModels(workspace.agentDir);
	for (const runtime of [pi, opi]) {
		expect(runtime.getError()).toBeUndefined();
		expect(runtime.getModel("gateway", "chat")).toMatchObject({
			api: gateway.api, baseUrl: gateway.baseUrl, compat: gateway.compat, ...gateway.modelOverrides.chat,
		});
		expect((await runtime.getAuth("gateway"))?.auth).toMatchObject({ apiKey: "fixture", headers: { "X-Key": "fixture" } });
	}
	expect(opi.collection.getAllModels("gateway")).toEqual(pi.getAllModels("gateway"));

	const { content } = await readModelServices();
	assert(content);
	const updated = {
		...gateway, extraBody: { custom: true }, dropParams: ["seed"],
		modelOverrides: { chat: { ...gateway.modelOverrides.chat, maxTokens: 8192, defaultThinkingLevel: "low" } },
	};
	await saveModelServices(content, editJsonc(content, ["providers", "gateway"], updated));
	const saved = (await readModelServices()).content;
	assert(saved);
	expect(parseModelsDocument(saved)).toEqual({ providers: { gateway: updated }, future: true });
	await pi.refresh({ allowNetwork: false });
	expect(pi.getError()).toBeUndefined();
	expect(pi.getModel("gateway", "chat")?.maxTokens).toBe(8192);
	const reloaded = await fixtureModels(workspace.agentDir);
	expect(reloaded.collection.getAllModels("gateway")).toEqual(pi.getAllModels("gateway"));
	const chat = reloaded.getModel("gateway", "chat");
	assert(chat);
	expect(reloaded.defaultThinking(chat)).toBe("low");
});

it("models.json + auth.json: 请求优先使用存储凭据，按模型展开请求头，opi 扩展不影响 Pi", async () => {
	process.env.OPI_TEST_MODEL_KEY = "model-header";
	const received: IncomingHttpHeaders[] = [];
	const server = await startModelServer((_body, headers) => {
		received.push(headers);
		return { text: "ok" };
	});
	onTestFinished(server.close);
	const gateway = {
		api: "openai-completions", baseUrl: server.url, apiKey: "configured", extraBody: { opiFlag: true },
		headers: { "x-model": "provider" },
		models: [{ id: "chat", headers: { "X-Model": "definition" } }],
		modelOverrides: { chat: { headers: { "X-Model": "$OPI_TEST_MODEL_KEY" } } },
	};
	await saveModelServices(null, JSON.stringify({ providers: { gateway } }));
	await AuthStorage.create().modify("gateway", async () => ({ type: "api_key", key: "stored" }));
	const pi = await ModelRuntime.create({ refreshOnCreate: false });
	const opi = await fixtureModels(workspace.agentDir);
	for (const runtime of [pi, opi]) {
		const model = runtime.getModel("gateway", "chat");
		assert(model);
		const context = { messages: [{ role: "user" as const, content: "test", timestamp: 0 }] };
		const stream = runtime instanceof ModelRuntime ? runtime.streamSimple(model, context) : runtime.stream(model, context);
		expect((await stream.result()).stopReason).toBe("stop");
	}
	const headers = { authorization: "Bearer stored", "x-model": "model-header" };
	expect(received).toMatchObject([headers, headers]);
	expect(server.requests[0]).not.toHaveProperty("opiFlag");
	expect(server.requests[1]).toHaveProperty("opiFlag", true);
});

it("models.json: 内置服务仅含 opi 请求扩展时提示补充 Pi 原生字段，不覆盖原文件", async () => {
	const extensions = { extraBody: { custom: true }, dropParams: ["temperature"] };
	const incompatible = JSON.stringify({ providers: { anthropic: extensions } });
	await writeFile(join(workspace.agentDir, "models.json"), incompatible, { mode: 0o600 });
	const pi = await ModelRuntime.create({ refreshOnCreate: false });
	expect(pi.getError()).toContain("anthropic");
	expect((await fixtureModels(workspace.agentDir)).getError()).toBeUndefined();
	const source = JSON.stringify({ providers: { anthropic: { ...extensions, headers: {} } } });
	await saveModelServices(incompatible, source);
	await pi.refresh({ allowNetwork: false });
	expect(pi.getError()).toBeUndefined();
	const opi = await fixtureModels(workspace.agentDir);
	expect(opi.collection.getModels("anthropic")).toEqual(pi.getModels("anthropic"));
	await expect(saveModelServices(source, incompatible)).rejects.toThrow(/anthropic.*Pi.*headers/);
	expect((await readModelServices()).content).toBe(source);
});
