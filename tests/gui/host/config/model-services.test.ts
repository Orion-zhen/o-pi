import { editJsonc } from "../../../../src/gui/frontend/forms/config-text.ts";
import { writeConfigs } from "../../../helpers/configs.ts";
import { readSnapshot } from "../read-snapshot.ts";
import { access, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getApiProviders } from "@earendil-works/pi-ai/compat";
import { GuiHost } from "../../../../src/gui/host/host.ts";
import { handleGuiRequest } from "../../../../src/gui/host/request.ts";
import { parseModelsDocument } from "../../../../src/harness/models/config/document.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";
import { dispatchCurrent, queryCurrent } from "../current-session.ts";

const temp = useTempDir("opi-model-services-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");
let client: ReturnType<GuiHost["createClient"]>;
beforeEach(() => { setTestHome(temp.path); process.env.PI_CODING_AGENT_DIR = path.join(temp.path, ".pi", "agent"); client = new GuiHost().createClient(); });
afterEach(async () => { await client.host.dispose(); vi.restoreAllMocks(); });
const provider = { api: "openai-completions", baseUrl: "http://localhost:8080/v1", apiKey: "local", models: [{ id: "model" }] };

it("无会话时保存全局服务，保留注释、未知字段和非 OpenAI 服务", async () => {
	const initial = await client.query({ query: "modelServices" }, null);
	expect(initial.content).toBeNull();
	expect(initial.apis).toEqual(getApiProviders().map(({ api }) => api));
	const source = '{\n// 中文注释\n"providers": {"local": {"api":"openai-completions", "baseUrl":"http://localhost/v1", "apiKey":"$KEY", "extra":true}, "anthropic": {"apiKey":"!secret-command"}}, "custom": 1\n}';
	await client.dispatch({ action: "saveModelServices", original: null, content: source }, null);
	const edited = editJsonc(source, ["providers", "local", "name"], "本地模型");
	await client.dispatch({ action: "saveModelServices", original: source, content: edited }, null);
	expect(await readFile(initial.path, "utf8")).toBe(edited);
	expect(edited).toContain("// 中文注释");
	expect(parseModelsDocument(edited)).toMatchObject({ providers: { local: { extra: true, apiKey: "$KEY" }, anthropic: { apiKey: "!secret-command" } }, custom: 1 });
	if (process.platform !== "win32") expect((await stat(initial.path)).mode & 0o777).toBe(0o600);
});

it("保存配置不执行密钥命令", async () => {
	const marker = path.join(temp.path, "executed");
	const content = JSON.stringify({ providers: { local: { ...provider, apiKey: `!touch ${marker}`, extraBody: { custom: true } } } });
	await client.dispatch({ action: "saveModelServices", original: null, content }, null);
	await expect(access(marker)).rejects.toThrow();
});

it("拒绝 SDK 无法读取的块注释，保留字符串内的注释标记、行注释和尾逗号", async () => {
	const document = await client.query({ query: "modelServices" }, null);
	const content = '\uFEFF{\n// 行注释\n"providers":{"local":{"name":"/* literal */",},},\n}';
	await expect(client.dispatch({ action: "saveModelServices", original: null, content: "/* 块 */" + content.trimStart() }, null)).rejects.toThrow();
	await client.dispatch({ action: "saveModelServices", original: null, content }, null);
	expect(await readFile(document.path, "utf8")).toBe(content);
});

it("保存保留模型级 Anthropic API", async () => {
	const api = "anthropic-messages";
	const content = JSON.stringify({ providers: { local: { ...provider, models: [{ id: "model", api }] } } });
	const document = await client.query({ query: "modelServices" }, null);
	await client.dispatch({ action: "saveModelServices", original: null, content }, null);
	expect(await readFile(document.path, "utf8")).toBe(content);
});

it.each([
	{ maxRetries: -1 },
	{ models: [{ id: "model", contextWindow: 0 }] },
	{ extraBody: { model: "other" } },
])("保存时拒绝无效配置 %j，不泄露密钥或写入文件", async (patch) => {
	const content = JSON.stringify({ providers: { local: { ...provider, apiKey: "secret-value", ...patch } } });
	const result = client.dispatch({ action: "saveModelServices", original: null, content }, null);
	await expect(result).rejects.toThrow();
	await expect(result).rejects.not.toThrow("secret-value");
	expect((await client.query({ query: "modelServices" }, null)).content).toBeNull();
});

it.each([
	["modelServices", "saveModelServices", '{"providers":{}}'], ["mcpConfig", "saveMcpConfig", "{}"],
] as const)("%s 不把新建或删除的空文件当作原版本", async (query, action, content) => {
	const missing = await client.query({ query }, null);
	expect(missing.content).toBeNull();
	await mkdir(path.dirname(missing.path), { recursive: true });
	await writeFile(missing.path, "");
	await expect(client.dispatch({ action, original: missing.content, content }, null)).rejects.toThrow("已被修改");
	const empty = await client.query({ query }, null);
	expect(empty.content).toBe("");
	await rm(empty.path);
	await expect(client.dispatch({ action, original: empty.content, content }, null)).rejects.toThrow("已被修改");
	await expect(access(empty.path)).rejects.toThrow();
});

it("修复损坏配置后，拒绝覆盖外部修改", async () => {
	const document = await client.query({ query: "modelServices" }, null);
	await mkdir(path.dirname(document.path), { recursive: true });
	await writeFile(document.path, "{");
	expect((await client.query({ query: "modelServices" }, null)).content).toBe("{");
	await client.dispatch({ action: "saveModelServices", original: "{", content: '{"providers":{}}' }, null);
	const content = editJsonc('{"providers":{}}', ["providers", "local"], provider);
	const external = '{"providers":{"anthropic":{"apiKey":"$KEY"}}}';
	await writeFile(document.path, external);
	await expect(client.dispatch({ action: "saveModelServices", original: '{"providers":{}}', content }, null)).rejects.toThrow("已被修改");
	expect(await readFile(document.path, "utf8")).toBe(external);
});

async function savedModels() {
	const { path, content } = await client.query({ query: "modelServices" }, null);
	if (content === null) throw new Error("缺少已保存的模型配置");
	return { path, content };
}

async function startSession(config: Record<string, unknown>, ids = ["local"]) {
	process.env.PI_OFFLINE = "1";
	const document = await client.query({ query: "modelServices" }, null);
	await client.dispatch({ action: "saveModelServices", original: null, content: JSON.stringify({ providers: Object.fromEntries(ids.map((id) => [id, config])) }) }, null);
	const agentDir = path.dirname(document.path);
	await mkdir(path.join(agentDir, "configs"));
	await writeConfigs(agentDir, {
		resources: { default_project_trust: "never" },
		model: { default_provider: "local", default_model: "model" },
	});
	await writeFile(path.join(agentDir, "configs", "discord-presence.jsonc"), '{"enabled":false}');
	await client.host.start(temp.path);
}

it("添加并保存后仍可获取候选、继续添加，统一重载才注册模型，删除后不会自动加入", async () => {
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ data: [
		{ id: "remote", context_length: 32768, architecture: { input_modalities: ["text", "image"] } }, { id: "remote:high" }, { id: "second" },
	] }));
	await startSession(provider);
	expect(fetch).not.toHaveBeenCalled();
	const catalog = () => queryCurrent(client, { query: "modelServiceCatalog", provider: "local" });
	const candidates = (await catalog()).candidates;
	expect(candidates).toEqual([{ id: "remote", contextWindow: 32768, input: ["text", "image"] }, { id: "remote:high" }, { id: "second" }]);
	expect(String(fetch.mock.calls[0]?.[0])).toBe("http://localhost:8080/v1/models");
	expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Authorization")).toBe("Bearer local");
	const models = () => readSnapshot(client).models.filter(model => model.provider === "local");
	expect(models().map(({ id }) => id)).toEqual(["model"]);
	const document = await savedModels();
	const content = editJsonc(document.content, ["providers", "local", "models", 1], candidates[0]);
	await client.dispatch({ action: "saveModelServices", original: document.content, content }, null);
	expect(await catalog()).toMatchObject({ candidates, reloadRequired: true, connection: { status: "connected" } });
	expect(fetch).toHaveBeenCalledTimes(2);
	const second = editJsonc(content, ["providers", "local", "models", 2], candidates[2]);
	await client.dispatch({ action: "saveModelServices", original: content, content: second }, null);
	expect(await catalog()).toMatchObject({ candidates, reloadRequired: true, connection: { status: "connected" } });
	expect(models().map(({ id }) => id)).toEqual(["model"]);
	await dispatchCurrent(client, { action: "reload" });
	expect(models().find(model => model.id === "second")).toBeDefined();
	expect(models().find(model => model.id === "remote")).toMatchObject({ contextWindow: 32768 });
	expect(models().find(model => model.id === "remote:high")).toBeUndefined();
	expect((await catalog()).candidates).toEqual(candidates);
	const removed = editJsonc(second, ["providers", "local", "models", 1], undefined);
	await client.dispatch({ action: "saveModelServices", original: second, content: removed }, null);
	expect(await catalog()).toMatchObject({ candidates, reloadRequired: true, connection: { status: "connected" } });
	await dispatchCurrent(client, { action: "reload" });
	expect((await catalog()).candidates).toEqual(candidates);
	expect(models().find(model => model.id === "remote")).toBeUndefined();
});

it("用新服务草稿获取候选，服务和模型一起保存，手动重载后才可用", async () => {
	await startSession(provider);
	const document = await savedModels();
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ data: [{ id: "remote", context_length: 8192 }] }));
	const config = { api: provider.api, baseUrl: "https://new.test/v1", apiKey: "draft-key", headers: { "X-Test": "draft" } };
	const catalog = await queryCurrent(client, { query: "modelServiceCatalog", provider: "custom", draft: config });
	expect(catalog.reloadRequired).toBe(false);
	expect(catalog.candidates).toEqual([{ id: "remote", contextWindow: 8192 }]);
	expect(String(fetch.mock.calls[0]?.[0])).toBe("https://new.test/v1/models");
	const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers);
	expect(headers.get("Authorization")).toBe("Bearer draft-key");
	expect(headers.get("X-Test")).toBe("draft");
	expect((await savedModels()).content).toBe(document.content);
	const customModels = () => readSnapshot(client).models.filter(model => model.provider === "custom");
	expect(customModels()).toEqual([]);
	const content = editJsonc(document.content, ["providers", "custom"], { ...config, models: catalog.candidates });
	await client.dispatch({ action: "saveModelServices", original: document.content, content }, null);
	expect(customModels()).toEqual([]);
	await dispatchCurrent(client, { action: "reload" });
	expect(customModels()).toMatchObject([{ id: "remote", contextWindow: 8192 }]);
});

it("仅覆盖协议兼容选项的内置服务仍可继承 SDK 连接", async () => {
	await startSession(provider);
	const document = await savedModels();
	const auth = path.join(path.dirname(document.path), "auth.json");
	await writeFile(auth, JSON.stringify({ openai: { type: "api_key", key: "stored" } }));
	const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [] }));
	const draft = { api: "openai-responses", compat: {} };
	const catalog = await queryCurrent(client, { query: "modelServiceCatalog", provider: "openai", draft });
	expect(catalog.connection.status).toBe("connected");
	expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Authorization")).toBe("Bearer stored");
});

it("草稿可继承模型连接，混合协议只读本地候选及其覆盖值", async () => {
	await startSession(provider);
	const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [{ id: "remote" }] }));
	const first = { id: "first", api: provider.api, baseUrl: "https://first.test/v1", maxTokens: "1." };
	const query = (models: object[]) => handleGuiRequest(client, "query", {
		sessionId: client.selected?.id,
		value: { query: "modelServiceCatalog", provider: "custom", draft: {
			apiKey: "draft", models, modelOverrides: { first: { contextWindow: 4096, input: ["text", "image"] } },
		} },
	});
	expect(await query([first])).toMatchObject({ connection: { status: "connected" }, candidates: [{ id: "remote" }] });
	expect(String(fetch.mock.calls[0]?.[0])).toBe("https://first.test/v1/models");
	const second = { id: "second", api: "anthropic-messages", baseUrl: "https://second.test" };
	expect(await query([first, second])).toMatchObject({
		connection: { status: "catalog" }, candidates: [{ id: "first", contextWindow: 4096, input: ["text", "image"] }, { id: "second" }],
	});
	expect(fetch).toHaveBeenCalledOnce();
});

it("磁盘模型字段损坏不影响检测已加载的连接", async () => {
	await startSession(provider);
	const document = await savedModels();
	await writeFile(document.path, editJsonc(document.content, ["providers", "local", "models", 0, "contextWindow"], -1));
	vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [{ id: "candidate" }] }));
	expect(await queryCurrent(client, { query: "modelServiceCatalog", provider: "local" })).toMatchObject({
		reloadRequired: true, candidates: [{ id: "candidate" }], connection: { status: "connected" },
	});
});

it("服务已指定地址和协议时，模型排序和模型地址修改仅标记模型待重载", async () => {
	const one = { id: "model", api: "openai-completions" };
	const two = { id: "two", baseUrl: "https://two.test/v1" };
	await startSession({ ...provider, models: [one, two] });
	const document = await savedModels();
	const content = editJsonc(document.content, ["providers", "local", "models"], [{ ...two, baseUrl: "https://new.test/v1" }, one]);
	await client.dispatch({ action: "saveModelServices", original: document.content, content }, null);
	vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [] }));
	expect(await queryCurrent(client, { query: "modelServiceCatalog", provider: "local" })).toMatchObject({ reloadRequired: true, connection: { status: "connected" } });
});

it("检测同名服务的连接草稿不替换会话的地址和认证", async () => {
	await startSession(provider);
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ data: [] }));
	const query = { query: "modelServiceCatalog", provider: "local" } as const;
	const draft = { ...provider, baseUrl: "https://draft.test/v1", apiKey: "draft", models: [{ id: "model", contextWindow: "1." }] };
	expect(await queryCurrent(client, { ...query, draft })).toMatchObject({ reloadRequired: false, connection: { status: "connected" } });
	await queryCurrent(client, query);
	expect(fetch.mock.calls.map(([url, options]) => [String(url), new Headers(options?.headers).get("Authorization")])).toEqual([
		["https://draft.test/v1/models", "Bearer draft"],
		["http://localhost:8080/v1/models", "Bearer local"],
	]);
});

it("新地址不使用旧地址的存储凭据，草稿检测保留已保存配置的重载提示", async () => {
	await startSession(provider);
	const document = await savedModels();
	await writeFile(path.join(path.dirname(document.path), "auth.json"), JSON.stringify({ local: { type: "api_key", key: "stored" } }));
	const saved = { ...provider, baseUrl: "https://new.test/v1", apiKey: "saved" };
	const content = editJsonc(document.content, ["providers", "local"], saved);
	await client.dispatch({ action: "saveModelServices", original: document.content, content }, null);
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ data: [] }));
	const query = { query: "modelServiceCatalog", provider: "local" } as const;
	await queryCurrent(client, query);
	const draft = { api: provider.api, baseUrl: "https://draft.test/v1" };
	expect(await queryCurrent(client, { ...query, draft })).toMatchObject({ reloadRequired: true, connection: { status: "unconfigured" } });
	await queryCurrent(client, { ...query, draft: { ...draft, apiKey: "draft" } });
	await queryCurrent(client, { ...query, draft: { ...provider, authHeader: true } });
	expect(fetch.mock.calls.map(([, options]) => new Headers(options?.headers).get("Authorization"))).toEqual([
		"Bearer saved", "Bearer draft", "Bearer stored",
	]);
});

it("待重载时按已保存的地址和认证获取候选", async () => {
	await startSession(provider);
	const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [{ id: "remote" }] }));
	const document = await savedModels();
	let content = editJsonc(document.content, ["providers", "local", "baseUrl"], "https://new.test/v1");
	content = editJsonc(content, ["providers", "local", "apiKey"], "new-key");
	await client.dispatch({ action: "saveModelServices", original: document.content, content }, null);
	const query = { query: "modelServiceCatalog", provider: "local" } as const;
	expect(await queryCurrent(client, query)).toMatchObject({
		candidates: [{ id: "remote" }], reloadRequired: true,
		connection: { status: "connected", httpStatus: 200, checkedAt: expect.any(Number), latencyMs: expect.any(Number) },
	});
	expect(String(fetch.mock.calls[0]?.[0])).toBe("https://new.test/v1/models");
	expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Authorization")).toBe("Bearer new-key");
	fetch.mockResolvedValue(Response.json({ data: [{ id: "new-remote" }] }));
	await dispatchCurrent(client, { action: "reload" });
	expect(await queryCurrent(client, query)).toMatchObject({ candidates: [{ id: "new-remote" }], reloadRequired: false, connection: { status: "connected" } });
	expect(String(fetch.mock.calls[1]?.[0])).toBe("https://new.test/v1/models");
	expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get("Authorization")).toBe("Bearer new-key");
});

it("未配置认证时不请求服务，保存认证后即可获取候选", async () => {
	await startSession({ ...provider, apiKey: undefined });
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ data: [{ id: "remote" }] }));
	const query = { query: "modelServiceCatalog", provider: "local" } as const;
	expect(await queryCurrent(client, query)).toMatchObject({ candidates: [], connection: { status: "unconfigured" } });
	const document = await savedModels();
	const content = editJsonc(document.content, ["providers", "local", "apiKey"], "new-key");
	await client.dispatch({ action: "saveModelServices", original: document.content, content }, null);
	expect(fetch).not.toHaveBeenCalled();
	expect(await queryCurrent(client, query)).toMatchObject({ reloadRequired: true, candidates: [{ id: "remote" }], connection: { status: "connected" } });
	await dispatchCurrent(client, { action: "reload" });
	expect(await queryCurrent(client, query)).toMatchObject({ candidates: [{ id: "remote" }], connection: { status: "connected" } });
	expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Authorization")).toBe("Bearer new-key");
});

it("先保存空服务即可获取候选，再保存模型，手动重载一次后可选", async () => {
	await startSession(provider);
	const document = await savedModels();
	const content = editJsonc(document.content, ["providers", "new"], { api: provider.api, baseUrl: provider.baseUrl, apiKey: "new-key" });
	await client.dispatch({ action: "saveModelServices", original: document.content, content }, null);
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ data: [{ id: "remote" }] }));
	const catalog = await queryCurrent(client, { query: "modelServiceCatalog", provider: "new" });
	expect(catalog).toMatchObject({ candidates: [{ id: "remote" }], reloadRequired: true, connection: { status: "connected" } });
	expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Authorization")).toBe("Bearer new-key");
	const updated = editJsonc(content, ["providers", "new", "models"], catalog.candidates);
	await client.dispatch({ action: "saveModelServices", original: content, content: updated }, null);
	expect(readSnapshot(client).models.some(model => model.provider === "new")).toBe(false);
	expect(await queryCurrent(client, { query: "modelServiceCatalog", provider: "local" })).toMatchObject({ candidates: [{ id: "remote" }], connection: { status: "connected" } });
	await dispatchCurrent(client, { action: "reload" });
	expect(readSnapshot(client).models).toContainEqual(expect.objectContaining({ provider: "new", id: "remote" }));
	expect(await queryCurrent(client, { query: "modelServiceCatalog", provider: "new" })).toMatchObject({ candidates: [{ id: "remote" }], reloadRequired: false });
});

it("候选获取失败或返回空列表不影响已配置模型和保存", async () => {
	await startSession(provider);
	const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("https://secret:password@models.test/v1 sk-secret"))
		.mockResolvedValueOnce(Response.json({ data: [] }));
	const query = { query: "modelServiceCatalog", provider: "local" } as const;
	const failed = await queryCurrent(client, query);
	expect(JSON.stringify(failed)).not.toMatch(/secret|password/);
	expect(failed.connection).toMatchObject({ status: "network-error", httpStatus: null });
	expect(await queryCurrent(client, query)).toMatchObject({ candidates: [], connection: { status: "connected" } });
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(readSnapshot(client).models.filter(model => model.provider === "local").map(({ id }) => id)).toEqual(["model"]);
});

it("静态服务保存后提示重载，重载更新当前模型", async () => {
	await startSession(provider);
	vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [] }));
	const document = await savedModels();
	const content = editJsonc(document.content, ["providers", "local", "models", 0, "contextWindow"], 32768);
	await client.dispatch({ action: "saveModelServices", original: document.content, content }, null);
	expect(await queryCurrent(client, { query: "modelServiceCatalog", provider: "local" })).toMatchObject({ reloadRequired: true });
	await dispatchCurrent(client, { action: "reload" });
	expect(await queryCurrent(client, { query: "modelServiceCatalog", provider: "local" })).toMatchObject({ reloadRequired: false });
	expect(readSnapshot(client).model).toMatchObject({ id: "model", contextWindow: 32768 });
});

it("多个服务同时检测时限制并发，排队服务最终也能获取候选", async () => {
	const ids = ["local", "second", "third", "fourth"];
	await startSession(provider, ids);
	const pending: ReturnType<typeof Promise.withResolvers<Response>>[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(() => {
		const request = Promise.withResolvers<Response>();
		pending.push(request);
		return request.promise;
	});
	const results = Promise.all(ids.map((provider) => queryCurrent(client, { query: "modelServiceCatalog", provider })));
	await vi.waitFor(() => expect(pending).toHaveLength(3));
	for (const request of pending.slice()) request.resolve(Response.json({ data: [{ id: "remote" }] }));
	await vi.waitFor(() => expect(pending).toHaveLength(4));
	pending[3]?.resolve(Response.json({ data: [{ id: "remote" }] }));
	for (const result of await results) expect(result).toMatchObject({ candidates: [{ id: "remote" }], connection: { status: "connected" } });
});

it("宿主退出取消多个服务的在途和排队检测，不启动剩余请求", async () => {
	const ids = ["local", "second", "third", "fourth"];
	await startSession(provider, ids);
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => new Promise<Response>((_resolve, reject) => {
		const signal = init?.signal;
		if (!signal) throw new Error("缺少取消信号");
		signal.addEventListener("abort", () => reject(signal.reason), { once: true });
	}));
	const results = Promise.allSettled(ids.map((provider) => queryCurrent(client, { query: "modelServiceCatalog", provider })));
	await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
	await client.host.dispose();
	expect((await results).map(({ status }) => status)).toEqual(Array(4).fill("rejected"));
	expect(fetch).toHaveBeenCalledTimes(3);
});

it("重载取消多个服务的旧检测和排队请求，之后可检测新配置", async () => {
	const ids = ["local", "second", "third", "fourth"];
	await startSession(provider, ids);
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => new Promise<Response>((_resolve, reject) => {
		const signal = init?.signal;
		if (!signal) throw new Error("缺少取消信号");
		signal.addEventListener("abort", () => reject(signal.reason), { once: true });
	}));
	const revision = readSnapshot(client).modelServicesRevision;
	const results = Promise.allSettled(ids.map((provider) => queryCurrent(client, { query: "modelServiceCatalog", provider })));
	await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
	await dispatchCurrent(client, { action: "reload" });
	expect((await results).map(({ status }) => status)).toEqual(Array(4).fill("rejected"));
	expect(fetch).toHaveBeenCalledTimes(3);
	expect(readSnapshot(client).modelServicesRevision).toBeGreaterThan(revision);
	fetch.mockImplementation(async () => Response.json({ data: [] }));
	expect(await queryCurrent(client, { query: "modelServiceCatalog", provider: "local" })).toMatchObject({ connection: { status: "connected" } });
});
