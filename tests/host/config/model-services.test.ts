import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { applyEdits, modify } from "jsonc-parser";
import { writeConfigs } from "../../helpers/configs.ts";
import { access, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import { bindRequests } from "../../../src/protocol/connection.ts";
import { parseModelsDocument } from "../../../src/harness/models/config/document.ts";
import type { ProviderConfig } from "../../../src/harness/models/config/schema.ts";
import { useHostHome } from "../fixtures.ts";
import { currentSession } from "../current-session.ts";
import { replayEvents } from "../read-snapshot.ts";

const temp = useHostHome("opi-model-services-", ".pi/agent");
let client: ReturnType<AppHost["createClient"]>;
beforeEach(() => { client = new AppHost().createClient(); });
afterEach(async () => { await client.host.dispose(); vi.restoreAllMocks(); });
const provider = { api: "openai-completions", baseUrl: "http://localhost:8080/v1", apiKey: "local", models: [{ id: "model" }] };
const sdk = builtinModels();

const { snapshot, reload, query } = currentSession(() => client);
const models = (id = "local") => snapshot().models.filter(model => model.provider === id);
const load = () => bindRequests(client).global.query({ query: "modelServices" });
const save = (original: string | null, content: string) => bindRequests(client).global.dispatch({ action: "saveModelServices", original, content });

function checkCatalog(provider = "local", draft?: Record<string, unknown>) {
	return query({ query: "modelServiceCatalog", provider, ...(draft && { draft }) });
}

function mockCatalog(data: { id: string; context_length?: number; architecture?: { input_modalities: string[] } }[] = []) {
	return vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ data }));
}

async function editProvider(path: (string | number)[], value: unknown, original?: string) {
	const source = original ?? (await savedModels()).content;
	const content = editJsonc(source, ["providers", ...path], value);
	await save(source, content);
	return content;
}

function editJsonc(content: string, path: (string | number)[], value: unknown) {
	return applyEdits(content, modify(content, path, value, {}));
}

it("无会话时保存全局服务，保留注释、未知字段和非 OpenAI 服务", async () => {
	const initial = await load();
	expect(initial.content).toBeNull();
	expect(initial.sdk.openai?.chat).toBe("openai-responses");
	expect(initial.apis.chat).toContain("openai-completions");
	expect(initial.apis.image).toContain("openrouter-images");
	expect(initial.apis.classifier).toContain("llama-cpp-classify");
	const source = `\uFEFF{
		// 中文注释
		"providers": {
			"local": {"api":"openai-completions", "baseUrl":"http://localhost/v1", "apiKey":"$KEY", "extra":true,
				"models":[{"id":"model", "name":"/* literal */", "api":"anthropic-messages"}]},
			"anthropic": {"apiKey":"!secret-command"},
		}, "custom": 1,
	}`;
	await save(initial.content, source);
	expect(await readFile(initial.path, "utf8")).toBe(source);
	if (process.platform !== "win32") expect((await stat(initial.path)).mode & 0o777).toBe(0o600);
});

it.each([
	{ baseUrl: provider.baseUrl, models: [{ id: "a", api: provider.api }, { id: "b" }], field: "api" },
	{ api: provider.api, models: [{ id: "m" }], field: "baseUrl" },
	{ baseUrl: provider.baseUrl, models: [{ id: "m", type: "image", api: provider.api }], field: "api" },
])("保存前拒绝缺少或误用 $field 的自定义模型 $models", async ({ field, ...config }) => {
	const result = save(null, JSON.stringify({ providers: { custom: { ...config, apiKey: "secret-value" } } }));
	await expect(result).rejects.toThrow(new RegExp(`custom.*${field}`, "i"));
	await expect(result).rejects.not.toThrow("secret-value");
	expect((await load()).content).toBeNull();
});

it.each([{}, { api: "typo", baseUrl: provider.baseUrl }])("保存拒绝无有效设置或无协议实现的服务 %j", async config => {
	await expect(save(null, JSON.stringify({ providers: { custom: config } }))).rejects.toThrow(/custom/);
	expect((await load()).content).toBeNull();
});

it("保存依赖 SDK 目录的模型时报告缓存读取错误，不写入配置", async () => {
	await mkdir(temp.agentDir, { recursive: true });
	await writeFile(path.join(temp.agentDir, "models-store.json"), "[]");
	const content = JSON.stringify({ providers: { openai: { models: [{ id: "inherited" }] } } });
	await expect(save(null, content)).rejects.toThrow(/openai.*models-store.json/);
	expect((await load()).content).toBeNull();
});

it("保存配置不执行密钥命令", async () => {
	const marker = path.join(temp.path, "executed");
	const content = JSON.stringify({ providers: { local: { ...provider, apiKey: `!touch ${marker}`, extraBody: { custom: true } } } });
	await save(null, content);
	await expect(access(marker)).rejects.toThrow();
});

it("外部新建空文件后须重新读取才能修复，后续保存仍检查版本", async () => {
	const missing = await load();
	await mkdir(path.dirname(missing.path), { recursive: true });
	await writeFile(missing.path, "");
	const content = JSON.stringify({ providers: { local: provider } });
	await expect(save(missing.content, content)).rejects.toThrow("已被修改");
	const empty = await load();
	expect(empty.content).toBe("");
	await save(empty.content, content);
	const external = '{"providers":{"anthropic":{"apiKey":"$KEY"}}}';
	await writeFile(empty.path, external);
	await expect(save(content, '{"providers":{}}')).rejects.toThrow("已被修改");
	expect(await readFile(empty.path, "utf8")).toBe(external);
});

async function savedModels() {
	const { path, content } = await load();
	if (content === null) throw new Error("缺少已保存的模型配置");
	return { path, content };
}

async function startSession(config: ProviderConfig = provider, ids = ["local"]) {
	await save(null, JSON.stringify({ providers: Object.fromEntries(ids.map((id) => [id, config])) }));
	const agentDir = temp.agentDir;
	await writeConfigs(agentDir, {
		resources: { default_project_trust: "never" },
		model: { default_provider: "local", default_model: "model" },
	});
	await writeFile(path.join(agentDir, "configs", "discord-presence.jsonc"), '{"enabled":false}');
	await client.host.start(temp.path);
}

it("缓存损坏时重载仍应用不依赖目录的服务配置", async () => {
	await startSession();
	const source = await editProvider(["openai"], { models: [{ id: "inherited" }] });
	await editProvider(["local", "models", 1], { id: "explicit" }, source);
	await writeFile(path.join(temp.agentDir, "models-store.json"), "[]");
	await reload();
	expect(models().map(model => model.id)).toEqual(["model", "explicit"]);
	const notices = replayEvents(client).findLast(event => event.type === "notices")?.value;
	expect(notices).toContainEqual(expect.objectContaining({ text: expect.stringMatching(/openai.*models-store.json/) }));
});

it("添加并保存后仍可获取候选、继续添加，统一重载才注册模型，删除后不会自动加入", async () => {
	const fetch = mockCatalog([
		{ id: "remote", context_length: 32768, architecture: { input_modalities: ["text", "image"] } }, { id: "remote:high" }, { id: "second" },
	]);
	await startSession();
	expect(fetch).not.toHaveBeenCalled();
	const candidates = (await checkCatalog()).candidates;
	expect(candidates).toEqual([{ id: "remote", contextWindow: 32768, input: ["text", "image"] }, { id: "remote:high" }, { id: "second" }]);
	expect(String(fetch.mock.calls[0]?.[0])).toBe("http://localhost:8080/v1/models");
	expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Authorization")).toBe("Bearer local");
	expect(models().map(({ id }) => id)).toEqual(["model"]);
	const content = await editProvider(["local", "models", 1], candidates[0]);
	const updated = await checkCatalog();
	expect(updated).toMatchObject({ candidates, reloadRequired: true, connection: { status: "connected" } });
	const second = await editProvider(["local", "models", 2], updated.candidates[2], content);
	expect(models().map(({ id }) => id)).toEqual(["model"]);
	await reload();
	expect(models()).toMatchObject([{ id: "model" }, { id: "remote", contextWindow: 32768 }, { id: "second" }]);
	await editProvider(["local", "models", 1], undefined, second);
	await reload();
	expect((await checkCatalog()).candidates).toEqual(candidates);
	expect(models().map(model => model.id)).toEqual(["model", "second"]);
});

it("Radius OAuth 必须显式指定服务地址，保存和预览均不能借用内置地址", async () => {
	await startSession();
	const { content } = await savedModels();
	const fetch = mockCatalog();
	const draft = { oauth: "radius", apiKey: "secret-value" };
	await expect(editProvider(["openai"], draft, content)).rejects.toThrow(/openai.*baseUrl/);
	await expect(checkCatalog("openai", draft)).rejects.toThrow(/openai.*baseUrl/);
	expect((await savedModels()).content).toBe(content);
	expect(fetch).not.toHaveBeenCalled();
	await editProvider(["openai"], { ...draft, baseUrl: "https://gateway.test/v1" }, content);
});

it("用新服务草稿获取候选，服务和模型一起保存，手动重载后才可用", async () => {
	await startSession();
	const document = await savedModels();
	const fetch = mockCatalog([{ id: "remote", context_length: 8192 }]);
	const config = { api: provider.api, baseUrl: "https://new.test/v1", apiKey: "draft-key", headers: { "X-Test": "draft" } };
	const catalog = await checkCatalog("custom", config);
	expect(catalog.reloadRequired).toBe(false);
	expect(catalog.candidates).toEqual([{ id: "remote", contextWindow: 8192 }]);
	expect(String(fetch.mock.calls[0]?.[0])).toBe("https://new.test/v1/models");
	const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers);
	expect(headers.get("Authorization")).toBe("Bearer draft-key");
	expect(headers.get("X-Test")).toBe("draft");
	expect((await savedModels()).content).toBe(document.content);
	expect(models("custom")).toEqual([]);
	await editProvider(["custom"], { ...config, models: catalog.candidates }, document.content);
	expect(models("custom")).toEqual([]);
	await reload();
	expect(models("custom")).toMatchObject([{ id: "remote", contextWindow: 8192 }]);
});

it("OpenRouter 文图模型同时提供聊天和绘图候选，协议来自同类型的 SDK 目录", async () => {
	await startSession();
	const image = sdk.getModelsOfType("image", "openrouter").find(m => sdk.getModel("openrouter", m.id));
	if (!image) throw new Error("OpenRouter 缺少同时支持聊天和绘图的模型");
	const { id, api } = image;
	const architecture = { input_modalities: ["text", "image"], output_modalities: ["text", "image"] };
	mockCatalog([{ id, context_length: 32768, architecture }]);
	const catalog = await checkCatalog("openrouter", { apiKey: "fixture", api: "openai-completions" });
	expect(catalog.candidates.filter(model => model.id === id)).toEqual(expect.arrayContaining([
		{ id, input: ["text", "image"], contextWindow: 32768 },
		{ id, type: "image", api, input: ["text", "image"], output: ["text", "image"] },
	]));
});

it("同名模型的本地候选只含定义，不带请求头或覆盖，重载后只有聊天模型进入会话列表", async () => {
	await startSession({ ...provider, api: "azure-openai-responses", models: [
		{ id: "model", contextWindow: 4096 },
		{ id: "model", type: "image", api: "pi-image", headers: { Key: "secret" } },
		{ id: "model", type: "classifier", api: "pi-decision", contextWindow: 8192 },
	] });
	await editProvider(["local", "classifierModelOverrides"], { model: { contextWindow: 256 } });
	const candidates = [
		{ id: "model", input: ["text"], contextWindow: 4096 },
		{ id: "model", type: "image", api: "pi-image", input: ["text"], output: ["image"] },
		{ id: "model", type: "classifier", api: "pi-decision", input: ["text"], contextWindow: 8192 },
	];
	expect((await checkCatalog()).candidates).toEqual(candidates);
	await reload();
	expect((await checkCatalog()).candidates).toEqual(candidates);
	expect(models()).toMatchObject([{ id: "model", contextWindow: 4096 }]);
});

it("Cloudflare 使用已存账户和密钥，新增分类定义不固化已加载的覆盖", async () => {
	const service = "cloudflare-workers-ai";
	await startSession();
	const model = sdk.getModelsOfType("classifier", service)[0];
	if (!model) throw new Error("Cloudflare 缺少内置分类模型");
	const { id, contextWindow, api } = model;
	const override = contextWindow + 1;
	await writeFile(path.join(temp.agentDir, "auth.json"), JSON.stringify({
		[service]: { type: "api_key", key: "stored", env: { CLOUDFLARE_ACCOUNT_ID: "account" } },
	}));
	await editProvider([service], { classifierModelOverrides: { [id]: { contextWindow: override } } });
	await reload();
	const fetch = mockCatalog();
	const catalog = await checkCatalog(service);
	expect(catalog).toMatchObject({ reloadRequired: false, connection: { status: "connected" } });
	expect(String(fetch.mock.calls[0]?.[0])).toBe("https://api.cloudflare.com/client/v4/accounts/account/ai/v1/models");
	expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Authorization")).toBe("Bearer stored");
	const candidate = catalog.candidates.find(model => model.type === "classifier" && model.id === id);
	expect(candidate).toMatchObject({ api, contextWindow });
	expect((await query({ query: "modelServiceProtocols" }))[service]?.apis[`classifier:${id}`]).toBe(api);
	await editProvider([service, "models"], [candidate]);
	const saved = parseModelsDocument((await savedModels()).content).providers[service];
	expect(saved).toMatchObject({ models: [{ id, contextWindow }], classifierModelOverrides: { [id]: { contextWindow: override } } });
});

it("未认证时仍可查询同名图片模型的 SDK 协议并重置覆盖", async () => {
	await startSession();
	const model = sdk.getModelsOfType("image", "radius")[0];
	if (!model) throw new Error("缺少内置图片模型");
	const image = { type: "image", id: model.id };
	await editProvider(["radius"], { models: [{ ...image, api: "openrouter-images" }] });
	await reload();
	const catalog = await checkCatalog("radius");
	expect(catalog.connection.status).toBe("unconfigured");
	expect((await query({ query: "modelServiceProtocols" })).radius?.apis[`image:${model.id}`]).toBe(model.api);
	await editProvider(["radius", "models"], [image]);
	await reload();
	expect((await checkCatalog("radius")).reloadRequired).toBe(false);
});

it("仅覆盖协议兼容选项的内置服务仍可继承 SDK 连接", async () => {
	await startSession();
	const auth = path.join(temp.agentDir, "auth.json");
	await writeFile(auth, JSON.stringify({ openai: { type: "api_key", key: "stored" } }));
	const fetch = mockCatalog();
	const draft = { api: "openai-responses", compat: {} };
	const catalog = await checkCatalog("openai", draft);
	expect(catalog.connection.status).toBe("connected");
	expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Authorization")).toBe("Bearer stored");
});

it("磁盘模型字段损坏不影响检测已加载的连接", async () => {
	await startSession();
	const document = await savedModels();
	await writeFile(document.path, editJsonc(document.content, ["providers", "local", "models", 0, "contextWindow"], -1));
	mockCatalog([{ id: "candidate" }]);
	expect(await checkCatalog()).toMatchObject({
		reloadRequired: true, candidates: [{ id: "candidate" }], connection: { status: "connected" },
	});
});

it("调整模型顺序和地址后仍按服务地址检测，重载更新当前模型", async () => {
	const one = { id: "model", api: provider.api };
	const two = { id: "two", baseUrl: "https://two.test/v1" };
	await startSession({ ...provider, models: [one, two] });
	await editProvider(["local", "models"], [{ ...two, baseUrl: "https://new.test/v1" }, { ...one, contextWindow: 32768 }]);
	const fetch = mockCatalog();
	expect(await checkCatalog()).toMatchObject({ reloadRequired: true, connection: { status: "connected" } });
	expect(String(fetch.mock.calls[0]?.[0])).toBe(`${provider.baseUrl}/models`);
	await reload();
	expect((await checkCatalog()).reloadRequired).toBe(false);
	expect(snapshot().model).toMatchObject({ id: "model", contextWindow: 32768 });
});

it("草稿检测不替换已保存的连接，保存后无需重载即可使用新地址和密钥", async () => {
	await startSession();
	const fetch = mockCatalog([{ id: "remote" }]);
	const draft = { ...provider, baseUrl: "https://draft.test/v1", apiKey: "draft" };
	expect(await checkCatalog("local", draft)).toMatchObject({ reloadRequired: false, connection: { status: "connected" } });
	await checkCatalog();
	await editProvider(["local"], draft);
	expect(await checkCatalog()).toMatchObject({ candidates: [{ id: "remote" }], reloadRequired: true });
	expect(fetch.mock.calls.map(([url, options]) => [String(url), new Headers(options?.headers).get("Authorization")])).toEqual([
		["https://draft.test/v1/models", "Bearer draft"],
		["http://localhost:8080/v1/models", "Bearer local"],
		["https://draft.test/v1/models", "Bearer draft"],
	]);
});

it("新地址不使用旧地址的存储凭据，草稿检测保留已保存配置的重载提示", async () => {
	await startSession();
	await writeFile(path.join(temp.agentDir, "auth.json"), JSON.stringify({ local: { type: "api_key", key: "stored" } }));
	await editProvider(["local"], { ...provider, baseUrl: "https://new.test/v1", apiKey: "saved" });
	const fetch = mockCatalog();
	await checkCatalog();
	const draft = { api: provider.api, baseUrl: "https://draft.test/v1" };
	expect(await checkCatalog("local", draft)).toMatchObject({ reloadRequired: true, connection: { status: "unconfigured" } });
	await checkCatalog("local", { ...draft, apiKey: "draft" });
	await checkCatalog("local", { ...provider, authHeader: true });
	expect(fetch.mock.calls.map(([, options]) => new Headers(options?.headers).get("Authorization"))).toEqual([
		"Bearer saved", "Bearer draft", "Bearer stored",
	]);
});

it("未认证的新服务不发请求，补齐密钥后获取候选，保存模型并重载后可选", async () => {
	await startSession();
	const anonymous = await editProvider(["new"], { api: provider.api, baseUrl: provider.baseUrl });
	const fetch = mockCatalog([{ id: "remote" }]);
	expect(await checkCatalog("new")).toMatchObject({ candidates: [], connection: { status: "unconfigured" } });
	expect(fetch).not.toHaveBeenCalled();
	const content = await editProvider(["new", "apiKey"], "new-key", anonymous);
	const catalog = await checkCatalog("new");
	expect(catalog).toMatchObject({ candidates: [{ id: "remote" }], reloadRequired: true, connection: { status: "connected" } });
	expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Authorization")).toBe("Bearer new-key");
	await editProvider(["new", "models"], catalog.candidates, content);
	expect(models("new")).toEqual([]);
	await reload();
	expect(models("new")).toMatchObject([{ id: "remote" }]);
	expect(await checkCatalog("new")).toMatchObject({ candidates: [{ id: "remote" }], reloadRequired: false });
});

it("候选获取失败不泄露密钥，重试返回空列表不影响已配置模型", async () => {
	await startSession();
	vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("https://secret:password@models.test/v1 sk-secret"))
		.mockResolvedValueOnce(Response.json({ data: [] }));
	const failed = await checkCatalog();
	expect(JSON.stringify(failed)).not.toMatch(/secret|password/);
	expect(failed.connection).toMatchObject({ status: "network-error", httpStatus: null });
	expect(await checkCatalog()).toMatchObject({ candidates: [], connection: { status: "connected" } });
	expect(models().map(({ id }) => id)).toEqual(["model"]);
});

const ids = ["local", "second", "third", "fourth"];

it("多个服务同时检测时限制并发，排队服务最终也能获取候选", async () => {
	await startSession(provider, ids);
	const pending: ReturnType<typeof Promise.withResolvers<Response>>[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(() => {
		const request = Promise.withResolvers<Response>();
		pending.push(request);
		return request.promise;
	});
	const results = Promise.all(ids.map(id => checkCatalog(id)));
	await vi.waitFor(() => expect(pending).toHaveLength(3));
	for (const request of pending.slice()) request.resolve(Response.json({ data: [{ id: "remote" }] }));
	await vi.waitFor(() => expect(pending).toHaveLength(4));
	pending[3]?.resolve(Response.json({ data: [{ id: "remote" }] }));
	for (const result of await results) expect(result).toMatchObject({ candidates: [{ id: "remote" }], connection: { status: "connected" } });
});

it.each([
	{ name: "宿主退出取消多个服务的在途和排队检测，不启动剩余请求", shutdown: true },
	{ name: "重载取消多个服务的旧检测和排队请求，之后可检测新配置", shutdown: false },
])("$name", async ({ shutdown }) => {
	await startSession(provider, ids);
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => new Promise<Response>((_resolve, reject) => {
		const signal = init?.signal;
		if (!signal) throw new Error("缺少取消信号");
		signal.addEventListener("abort", () => reject(signal.reason), { once: true });
	}));
	const revision = snapshot().modelServicesRevision;
	const results = Promise.allSettled(ids.map(id => checkCatalog(id)));
	await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
	if (shutdown) await client.host.dispose();
	else await reload();
	expect((await results).map(({ status }) => status)).toEqual(Array(4).fill("rejected"));
	expect(fetch).toHaveBeenCalledTimes(3);
	if (shutdown) return;
	expect(snapshot().modelServicesRevision).toBeGreaterThan(revision);
	fetch.mockImplementation(async () => Response.json({ data: [] }));
	expect(await checkCatalog()).toMatchObject({ connection: { status: "connected" } });
});
