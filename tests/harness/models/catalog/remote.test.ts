import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getBuiltinModelDataGeneratedAt } from "@earendil-works/pi-ai/providers/all";
import { assert, expect, it, vi } from "vitest";
import { captureModelRequests, fixtureModels, loadProvider, saveModelService } from "../fixtures.ts";
import { startModelSession } from "../session-fixture.ts";
import { useModelServicesTestSetup } from "../test-support.ts";

const temp = useModelServicesTestSetup();
const online = { allowNetwork: true, providers: ["openai"] };

it("目录刷新在单次超时及 503 后恢复，重开会话可离线读取，未过期不重复请求", async () => {
	const { runtime } = await loadProvider(temp.path, {}, "openai");
	const model = runtime.getModel("openai", "m");
	const cancel = vi.fn();
	const fetch = vi.spyOn(globalThis, "fetch")
		.mockRejectedValue(new Error("不应再次请求目录"))
		.mockImplementationOnce(async (_url, init) => {
			const signal = init?.signal;
			if (!signal) throw new Error("缺少超时信号");
			signal.throwIfAborted();
			return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
		})
		.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 503 }))
		.mockResolvedValueOnce(Response.json([{ ...model, id: "fresh" }], { headers: { "last-modified": "Tue, 01 Jan 2030 00:00:00 GMT" } }));
	const timeout = AbortSignal.timeout;
	vi.spyOn(AbortSignal, "timeout").mockImplementationOnce(() => timeout(15));
	expect((await runtime.refresh(online)).errors.size).toBe(0);
	expect(fetch).toHaveBeenCalledTimes(3);
	expect(cancel).toHaveBeenCalledOnce();
	expect(runtime.getModel("openai", "fresh")).toBeDefined();
	const restored = await fixtureModels(temp.path);
	expect(restored.getModel("openai", "fresh")).toBeDefined();
	await restored.refresh(online);
	expect(fetch).toHaveBeenCalledTimes(3);
});

it("自定义 Radius 的预览和重开只从同一网关的 SDK 缓存继承协议", async () => {
	const baseUrl = "https://gateway.example.test/v1";
	const config = { baseUrl, oauth: "radius" } as const;
	await saveModelService(temp.path, config);
	const runtime = await fixtureModels(temp.path);
	const image = runtime.collection.getModelsOfType("image", "radius")[0];
	assert(image);
	const source = new URL(baseUrl).origin;
	await writeFile(join(temp.path, "models-store.json"), JSON.stringify({
		gateway: { source, models: [{ ...image, provider: "gateway", baseUrl }] },
	}));
	await runtime.refresh({ allowNetwork: false });
	const preview = runtime.previewProvider("gateway", config);
	expect(preview.getModelOfType("image", "gateway", image.id)?.api).toBe(image.api);
	expect(runtime.protocols().gateway?.gateway).toBe(baseUrl);
	expect(runtime.previewProvider("gateway", { ...config, baseUrl: "https://other.test/v1" }).getAllModels("gateway")).toEqual([]);
	await saveModelService(temp.path, { ...config, models: [{ type: "image", id: image.id, name: "绘图" }] });
	const restored = await fixtureModels(temp.path);
	expect(restored.getError()).toBeUndefined();
	expect(restored.collection.getModelOfType("image", "gateway", image.id)).toMatchObject({ api: image.api, name: "绘图" });
	await rm(join(temp.path, "models-store.json"));
	await restored.reload(new AbortController().signal);
	expect(restored.getError()).toContain(image.id);
	expect(restored.collection.getProvider("gateway")).toBeUndefined();
});

it("刷新移除被继承的 Radius 图片模型后，下一条聊天请求不再使用已撤销的服务覆盖", async ({ onTestFinished }) => {
	const { collection } = await fixtureModels(temp.path);
	const image = collection.getModelsOfType("image", "radius")[0];
	const chat = collection.getModels("radius")[0];
	assert(image && chat);
	await writeFile(join(temp.path, "auth.json"), JSON.stringify({ radius: { type: "api_key", key: "fixture" } }));
	const active = await startModelSession(temp.path, {
		baseUrl: "https://stale.example.test/v1", extraBody: { stale: true }, models: [{ type: "image", id: image.id }],
		modelOverrides: { [chat.id]: { name: "覆盖", defaultThinkingLevel: "low", headers: { "X-Stale": "yes" } } },
	}, { providerId: "radius", modelId: chat.id });
	onTestFinished(active.dispose);
	const runtime = active.session.modelRuntime;
	expect(active.session.model?.baseUrl).toContain("stale");
	expect(runtime.getModel("radius", chat.id)?.name).toBe("覆盖");
	await writeFile(join(temp.path, "models-store.json"), JSON.stringify({
		radius: { source: new URL(image.baseUrl).origin, models: [chat] },
	}));
	const result = await runtime.refresh({ providers: ["radius"], allowNetwork: false });
	expect(result.errors.get("radius")?.message).toContain(image.id);
	expect(runtime.collection.getAllModels("radius")).toEqual([chat]);
	expect(runtime.defaultThinking(chat)).toBeUndefined();
	const requests = captureModelRequests();
	await active.session.prompt("test", "followUp");
	expect(requests[0]?.url).toBe(`${chat.baseUrl}/messages`);
	expect(requests[0]?.headers.has("X-Stale")).toBe(false);
	expect(requests[0]?.body).not.toHaveProperty("stale");
	expect(runtime.collection.getModels("openai").length).toBeGreaterThan(0);
});

it("取消联网刷新后按最新磁盘目录更新已批准的模型，不提前放行新增模型", async () => {
	const { runtime } = await loadProvider(temp.path, {}, "openai");
	const model = runtime.getModel("openai", "m");
	assert(model);
	const lastModified = (getBuiltinModelDataGeneratedAt() ?? Date.now()) + 1000;
	const publish = (name: string, id: string) => writeFile(join(temp.path, "models-store.json"), JSON.stringify({
		openai: { lastModified, models: [{ ...model, id: "keep", name }, { ...model, id }] },
	}));
	const offline = { ...online, allowNetwork: false };
	const available = () => runtime.getAvailableSnapshot().filter(m => m.provider === "openai").map(m => m.id);
	await publish("旧定义", "removed");
	await runtime.refresh(offline);
	expect(available()).toContain("removed");
	await publish("新定义", "added");
	const controller = new AbortController();
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
		controller.abort();
		throw controller.signal.reason;
	});
	expect((await runtime.refresh({ ...online, signal: controller.signal })).aborted).toBe(true);
	expect(fetch).toHaveBeenCalledOnce();
	expect(runtime.getModel("openai", "added")).toBeDefined();
	expect(available()).not.toContain("removed");
	expect(available()).not.toContain("added");
	expect(runtime.getAvailableSnapshot()).toContainEqual(expect.objectContaining({ provider: "openai", id: "keep", name: "新定义" }));
	await runtime.refresh(offline);
	expect(available()).toContain("added");
});

it("模型目录缓存根结构损坏时保留原文件和内置目录", async () => {
	const { runtime } = await loadProvider(temp.path, {}, "openai");
	const file = join(temp.path, "models-store.json");
	await writeFile(file, "[]");
	const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("不应请求目录"));
	expect((await runtime.refresh(online)).errors.get("openai")?.message).toContain("models-store.json");
	expect(fetch).not.toHaveBeenCalled();
	expect(await readFile(file, "utf8")).toBe("[]");
	expect(runtime.collection.getModels("openai").length).toBeGreaterThan(1);
});

it("仅对临时网络故障有限重试，确定性错误直接上报", async () => {
	const { runtime } = await loadProvider(temp.path, {}, "openai");
	const reset = Object.assign(new Error("reset"), { code: "ECONNRESET" });
	const fetch = vi.spyOn(globalThis, "fetch")
		.mockRejectedValueOnce(reset)
		.mockRejectedValue(new TypeError("fetch failed", { cause: reset }));
	expect((await runtime.refresh(online)).errors.has("openai")).toBe(true);
	expect(fetch).toHaveBeenCalledTimes(3);
	const invalid = new TypeError("invalid request");
	fetch.mockClear().mockRejectedValue(invalid);
	expect((await runtime.refresh(online)).errors.get("openai")).toBe(invalid);
	expect(fetch).toHaveBeenCalledOnce();
});
