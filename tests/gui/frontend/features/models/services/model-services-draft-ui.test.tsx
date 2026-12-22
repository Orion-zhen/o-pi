import { act } from "react";
import { expect, it, vi } from "vitest";
import { parseModelsDocument } from "../../../../../../src/harness/models/config/document.ts";
import type { CatalogQuery, Query } from "../../../../../../src/protocol/queries.ts";
import type { ModelServiceCatalog } from "../../../../../../src/protocol/config/model-services.ts";
import { button, click, named } from "../../../forms/form-fixture.ts";
import { expectSaveEnabled, expectSourceBlocked, saveConfig, source } from "../../../forms/settings-fixture.tsx";
import { renderServices, serviceFixture, serviceQueries } from "./model-services-fixture.tsx";

const localService = () => button("编辑服务 local");

it("手写配置中的模型 ID 重复时只能编辑源码，不能保存", async () => {
	const content = JSON.stringify({ providers: { local: { models: [{ id: "m" }, { id: "m" }] } } });
	const send = await renderServices(content);
	expect(source().defaultValue).toBe(content);
	expectSourceBlocked();
	expect(named("添加服务")).toBeUndefined();
	expect(localService()).toBeNull();
	expect(document.querySelector('[role="alert"]')?.textContent).toContain("重复的模型 ID");
	expect(send).not.toHaveBeenCalled();
});

it("空配置可开始添加服务，切换到源码不会写入未添加的服务", async () => {
	const content = '{"providers":{}}';
	await renderServices(content);
	await click("添加服务");
	expect(document.querySelector('input[aria-label="服务 ID"]')).not.toBeNull();
	await click("models.json");
	expect(source("模型服务 JSON").defaultValue).toBe(content);
	expectSaveEnabled(false);
});

it("保存和放弃修改保留模型展开位置，放弃恢复最近保存的思考能力", async () => {
	const content = JSON.stringify({ providers: { local: { api: "openai-completions", models: [{ id: "m" }] } } });
	await renderServices(content);
	await click(localService());
	await click(button("编辑模型 m"));
	await click("采样参数");
	await click(button("思考能力"));
	await click("保存");
	expect(named("采样参数")?.getAttribute("aria-expanded")).toBe("true");
	await click(button("思考能力"));
	await click("放弃");
	expect(named("采样参数")?.getAttribute("aria-expanded")).toBe("true");
	expect(button("思考能力")?.getAttribute("aria-checked")).toBe("true");
});

it.each([undefined, false, true])("开关改回保存值 %s 后不再保存，默认值不显示重置按钮", async (authHeader) => {
	const content = JSON.stringify({ providers: { local: { api: "openai-completions", baseUrl: "http://localhost/v1", authHeader } } });
	const send = await renderServices(content);
	await click(localService());
	await click("请求设置");
	expectSaveEnabled(false);
	expect(!!button("重置强制 Bearer 认证")).toBe(authHeader === true);
	await click(button("强制 Bearer 认证"));
	expectSaveEnabled(true);
	expect(!!button("重置强制 Bearer 认证")).toBe(authHeader !== true);
	await click(button("强制 Bearer 认证"));
	expectSaveEnabled(false);
	expect(send).not.toHaveBeenCalled();
	await click("models.json");
	expect(source().defaultValue).toBe(content);
	expectSaveEnabled(false);
});

it("一个字段改回原值不会清除其他字段的待保存修改", async () => {
	const content = '{\n// 保留注释\n"providers":{"local":{"api":"openai-completions"}}\n}';
	const send = await renderServices(content);
	await click(localService());
	await click("协议兼容");
	await click(button("服务端存储"));
	await click("请求设置");
	await click(button("强制 Bearer 认证"));
	await click(button("强制 Bearer 认证"));
	expectSaveEnabled(true);
	const action = await saveConfig(send, "saveModelServices");
	expect(action.original).toBe(content);
	expect(action.content).toContain("// 保留注释");
	expect(parseModelsDocument(action.content).providers.local).toEqual({ api: "openai-completions", compat: { supportsStore: false } });
	expectSaveEnabled(false);
	await click(button("服务端存储"));
	expectSaveEnabled(true);
	await click(button("服务端存储"));
	expectSaveEnabled(false);
});

it("改回默认值不同于已保存值时隐藏重置按钮，但仍需保存", async () => {
	const content = JSON.stringify({ providers: { local: { api: "openai-completions", baseUrl: "http://localhost/v1", authHeader: true } } });
	const send = await renderServices(content);
	await changeAuthHeader();
	expect(button("重置强制 Bearer 认证")).toBeNull();
	expectSaveEnabled(true);
	const action = await saveConfig(send, "saveModelServices");
	expect(send).toHaveBeenCalledOnce();
	expect(action.original).toBe(content);
	expect(JSON.parse(action.content).providers.local.authHeader).toBeUndefined();
	expectSaveEnabled(false);
});

const reloadTag = () => document.querySelector(".service-form > .service-tag");
const badge = () => document.querySelector<HTMLButtonElement>(".service-connection");
function connectionFixture() {
	const content = JSON.stringify({ providers: { local: {
		api: "openai-completions", baseUrl: "http://localhost/v1", apiKey: "local", models: [{ id: "m" }],
	} } });
	const value: ModelServiceCatalog = {
		candidates: [{ id: "m", contextWindow: 8192 }, { id: "remote" }], reloadRequired: false,
		connection: { status: "connected", httpStatus: 200, checkedAt: Date.now(), latencyMs: 12 },
	};
	const { send, render } = serviceFixture(content);
	const catalogQuery = vi.fn<Query<CatalogQuery>>().mockResolvedValue(value);
	const query = serviceQueries(catalogQuery);
	function show(options: { sessionId?: string | null; revision?: number; ready?: boolean } = {}) {
		const { sessionId = "first", revision = 0, ready = true } = options;
		return render(sessionId ? { query, snapshot: { sessionId, modelServicesRevision: revision, canSubmit: ready } } : null);
	}
	function delayCheck() {
		const pending = Promise.withResolvers<ModelServiceCatalog>();
		catalogQuery.mockReturnValueOnce(pending.promise);
		return () => act(async () => pending.resolve(value));
	}
	return { show, catalogQuery, send, value, delayCheck };
}

async function changeAuthHeader() {
	await click(localService());
	await click("请求设置");
	await click(button("强制 Bearer 认证"));
}

async function openCandidates(id = "remote") {
	await click("添加模型");
	await click(document.querySelector<HTMLInputElement>('[aria-label="模型 ID"]'));
	const options = document.querySelectorAll<HTMLElement>('[role="option"]');
	expect(Array.from(options, option => option.textContent)).toEqual([id]);
	return options[0];
}

async function addCandidate(id: string) {
	await click(await openCandidates(id));
	await act(async () => document.querySelector(".service-add")?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
}

it("添加时同名候选只显示一次，添加后自动选择尚未定义的类型", async () => {
	const fixture = connectionFixture();
	const image = { id: "m", type: "image", api: "pi-image" } as const;
	const classifier = { id: "m", type: "classifier", api: "pi-decision", contextWindow: 2048 } as const;
	fixture.catalogQuery.mockResolvedValue({ ...fixture.value, candidates: [{ id: "m" }, image, classifier] });
	await fixture.show();
	await click(localService());
	await addCandidate("m");
	expect(button("收起模型 图片 m")).not.toBeNull();
	await addCandidate("m");
	expect(button("收起模型 分类 m")).not.toBeNull();
	expect(parseModelsDocument((await saveConfig(fixture.send, "saveModelServices")).content).providers.local?.models).toEqual([{ id: "m" }, image, classifier]);
});

it("聊天候选改为图片时保留输入设置，采用绘图协议并清除聊天上下文", async () => {
	const fixture = connectionFixture();
	const id = "google/gemini-3-pro-image";
	const image = { id, type: "image", api: "openrouter-chat-images" } as const;
	fixture.catalogQuery.mockResolvedValue({ ...fixture.value, candidates: [{ id, contextWindow: 32768 }, image] });
	await fixture.show();
	await click(localService());
	await addCandidate(id);
	await click(button("image"));
	await click(document.querySelector<HTMLButtonElement>('[aria-label="模型类型"] [value="image"]'));
	const saved = await saveConfig(fixture.send, "saveModelServices");
	expect(parseModelsDocument(saved.content).providers.local?.models).toEqual([{ id: "m" }, { ...image, input: ["text", "image"] }]);
});

it("改为分类模型后提示补齐协议和上下文，不能保存未完成的定义", async () => {
	const fixture = connectionFixture();
	await fixture.show();
	await click(localService());
	await addCandidate("remote");
	await click(document.querySelector<HTMLButtonElement>('[aria-label="模型类型"] [value="classifier"]'));
	for (const label of ["模型 API 协议", "上下文 Token"]) {
		const field = document.querySelector(`[aria-label="${label}"][aria-invalid="true"]`);
		expect(document.getElementById(field?.getAttribute("aria-describedby") ?? "")?.textContent).toBe("必填");
	}
	expectSaveEnabled(false);
	await click(localService());
	const summary = document.querySelector('.model-service [role="alert"]')?.textContent;
	expect(summary).toContain("API 协议");
	expect(summary).toContain("上下文 Token");
	await click("models.json");
	expect(source().defaultValue).not.toMatch(/"api"\s*:\s*""/);
});

it("切换模型类型时保留公共字段、扩展和注释，不写入空协议", async () => {
	const content = `{"providers":{"a/b~c":{"api":"openai-completions","baseUrl":"https://local.test","models":[{
		"id":"m",
		// 保留扩展
		"custom":true, "input":["text","image"], "reasoning":true, "maxTokens":1024,
		"samplingParams":{"temperature":0.7}, "compat":{"supportsStore":false}
	}]}}}`;
	await renderServices(content);
	await click(button("编辑服务 a/b~c"));
	await click(button("编辑模型 m"));
	await click(document.querySelector<HTMLButtonElement>('[aria-label="模型类型"] [value="classifier"]'));
	expectSaveEnabled(false);
	expect(document.querySelectorAll('.service-model [aria-invalid="true"]')).toHaveLength(2);
	await click("models.json");
	const draft = source().defaultValue;
	expect(draft).toContain("// 保留扩展");
	expect(parseModelsDocument(draft).providers["a/b~c"]?.models).toEqual([{ id: "m", type: "classifier", custom: true, input: ["text", "image"] }]);
});

it("无服务协议和 SDK 来源时，聊天模型不能重置显式协议", async () => {
	await renderServices(JSON.stringify({ providers: { local: { baseUrl: "https://local.test", models: [{ id: "m", api: "openai-responses" }] } } }));
	await click(localService());
	await click(button("编辑模型 m"));
	await click("协议兼容");
	expect(button("重置模型 API 协议")).toBeNull();
});

it("同名模型排序时手动计费状态跟随模型", async () => {
	await renderServices(JSON.stringify({ providers: { local: { baseUrl: "https://local.test", api: "openai-completions",
		models: [{ id: "m" }, { type: "image", id: "m", api: "pi-image" }] } } }));
	await click(localService());
	await click(button("编辑模型 m"));
	await click("计费");
	await click(document.querySelector<HTMLButtonElement>('[aria-label="价格来源"] [value="manual"]'));
	const output = () => document.querySelector('[aria-label="模型 m"] [aria-label="输出单价"]');
	expect(output()).not.toBeNull();
	await click(button("下移 m"));
	expect(document.querySelector(".service-model")?.getAttribute("aria-label")).toBe("模型 图片 m");
	expect(output()).not.toBeNull();
});

it("收起的服务自动检测但不修改草稿，点击 badge 重测不会展开，表单复用候选", async () => {
	const fixture = connectionFixture();
	await fixture.show();
	expect(badge()?.textContent).toBe("已连接");
	expect(badge()?.getAttribute("data-tone")).toBe("success");
	expect(localService()?.getAttribute("aria-expanded")).toBe("false");
	expectSaveEnabled(false);
	expect(fixture.catalogQuery).toHaveBeenCalledOnce();
	await click(badge());
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(2);
	expect(localService()?.getAttribute("aria-expanded")).toBe("false");
	expectSaveEnabled(false);
	await click(localService());
	expect(localService()?.getAttribute("aria-expanded")).toBe("true");
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(2);
	await openCandidates();
	const finishCheck = fixture.delayCheck();
	await click("重新获取");
	expect(badge()?.textContent).toBe("检测中");
	expect(named("重新获取")?.disabled).toBe(true);
	expect(document.querySelector('[role="option"]')?.textContent).toBe("remote");
	await finishCheck();
	expect(badge()?.textContent).toBe("已连接");
});

it("连接草稿只在点击后检测，保存后显示待重载，重载后自动更新状态", async () => {
	const fixture = connectionFixture();
	await fixture.show();
	await changeAuthHeader();
	expect(badge()?.textContent).toBe("待保存");
	expect(badge()?.getAttribute("aria-disabled")).toBe("false");
	expect(fixture.catalogQuery).toHaveBeenCalledOnce();
	await click("获取模型");
	const draft = fixture.catalogQuery.mock.calls[1]?.[0].draft;
	expect(draft).toMatchObject({ authHeader: true, models: [{ id: "m" }] });
	expect(badge()?.textContent).toBe("已连接");
	expect(document.querySelector(".service-model-available")?.textContent).toBe("+1");
	expect(fixture.send).not.toHaveBeenCalled();
	fixture.catalogQuery.mockResolvedValueOnce({ ...fixture.value, reloadRequired: true });
	await click("保存");
	expect(badge()?.textContent).toBe("已连接");
	expect(reloadTag()?.textContent).toBe("待重载");
	await openCandidates();
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(3);
	await fixture.show({ revision: 1, ready: false });
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(3);
	expect(badge()?.getAttribute("aria-disabled")).toBe("true");
	await fixture.show({ revision: 1 });
	expect(badge()?.textContent).toBe("已连接");
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(4);
});

it("会话未就绪或正在检测时，两个重试入口都禁用，就绪变化不重复检测", async () => {
	const fixture = connectionFixture();
	const finishCheck = fixture.delayCheck();
	await fixture.show({ ready: false });
	await click(localService());
	const expectRetryDisabled = (disabled: boolean) => {
		expect(badge()?.getAttribute("aria-disabled")).toBe(String(disabled));
		expect((named("获取模型") ?? named("重新获取"))?.disabled).toBe(disabled);
	};
	expectRetryDisabled(true);
	await click(badge());
	expect(fixture.catalogQuery).not.toHaveBeenCalled();
	await fixture.show();
	expect(badge()?.textContent).toBe("检测中");
	expectRetryDisabled(true);
	await finishCheck();
	expectRetryDisabled(false);
	await fixture.show({ ready: false });
	expectRetryDisabled(true);
	await fixture.show();
	expectRetryDisabled(false);
	expect(fixture.catalogQuery).toHaveBeenCalledOnce();
	await click("重新获取");
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(2);
	expect(badge()?.textContent).toBe("已连接");
});

it("仅模型配置待重载时保留连接状态，表单单独提示重载", async () => {
	const fixture = connectionFixture();
	fixture.catalogQuery.mockResolvedValue({ ...fixture.value, reloadRequired: true });
	await fixture.show();
	expect(badge()?.textContent).toBe("已连接");
	await click(localService());
	expect(reloadTag()?.textContent).toBe("待重载");
});

it.each([
	["unavailable", "未检测", "未找到服务配置"],
	["unconfigured", "未配置认证", "请先配置认证"],
] as const)("%s 检测结果决定提示", async (status, label, message) => {
	const fixture = connectionFixture();
	fixture.catalogQuery.mockResolvedValue({ ...fixture.value, candidates: [], connection: { status } });
	await fixture.show();
	expect(badge()?.textContent).toBe(label);
	await click(localService());
	expect(document.querySelector(".service-form")?.textContent).toContain(message);
	expect(reloadTag()).toBeNull();
});

it("待重载提示独立于草稿检测，添加全部候选后不再提示选择", async () => {
	const fixture = connectionFixture();
	fixture.catalogQuery.mockResolvedValue({ ...fixture.value, reloadRequired: true });
	await fixture.show();
	await changeAuthHeader();
	expect(reloadTag()?.textContent).toBe("待重载");
	await click("获取模型");
	expect(reloadTag()?.textContent).toBe("待重载");
	await addCandidate("remote");
	expect(document.querySelector(".service-model-available:not([aria-hidden=true])")).toBeNull();
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(2);
});

it("查询失败显示安全文案，手动重试恢复连接状态", async () => {
	const fixture = connectionFixture();
	fixture.catalogQuery.mockRejectedValueOnce(new Error("sk-secret"));
	await fixture.show();
	expect(badge()?.textContent).toBe("检测失败");
	await click(localService());
	expect(document.querySelector(".service-form")?.textContent).toContain("获取候选模型失败，可重试或手动填写模型 ID");
	expect(document.body.textContent).not.toContain("sk-secret");
	await fixture.show({ ready: false });
	await fixture.show();
	expect(fixture.catalogQuery).toHaveBeenCalledOnce();
	await click("重新获取");
	expect(badge()?.textContent).toBe("已连接");
	expect(document.querySelector(".service-form")?.textContent).not.toContain("获取候选模型失败");
});

it("无会话显示未检测，不发起请求", async () => {
	const fixture = connectionFixture();
	await fixture.show({ sessionId: null });
	expect(badge()?.textContent).toBe("未检测");
	await click(badge());
	expect(fixture.catalogQuery).not.toHaveBeenCalled();
	await fixture.show();
	expect(badge()?.textContent).toBe("已连接");
	expect(fixture.catalogQuery).toHaveBeenCalledOnce();
});

it("在途检测不能覆盖连接草稿的待保存状态", async () => {
	const fixture = connectionFixture();
	const finishCheck = fixture.delayCheck();
	await fixture.show();
	expect(badge()?.textContent).toBe("检测中");
	await changeAuthHeader();
	await finishCheck();
	expect(badge()?.textContent).toBe("待保存");
	expect(button("强制 Bearer 认证")?.getAttribute("aria-checked")).toBe("true");
	await click("放弃");
	expect(badge()?.textContent).toBe("已连接");
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(2);
});

it("服务拒绝认证后显示失败提示，重试成功后恢复连接状态", async () => {
	const fixture = connectionFixture();
	fixture.catalogQuery.mockResolvedValueOnce({ ...fixture.value, candidates: [], connection: {
		status: "auth-failed", checkedAt: Date.now(), latencyMs: 10, httpStatus: 401,
	} });
	await fixture.show();
	expect(badge()?.textContent).toBe("认证失败");
	expect(badge()?.getAttribute("data-tone")).toBe("error");
	await click(localService());
	expect(document.querySelector(".service-form")?.textContent).toContain("获取候选模型失败，可重试或手动填写模型 ID");
	await click("重新获取");
	expect(badge()?.textContent).toBe("已连接");
});

it.each(["success", "failure"] as const)("切换会话清除旧候选，旧检测的 %s 不覆盖新会话", async (outcome) => {
	const fixture = connectionFixture();
	const previous = Promise.withResolvers<ModelServiceCatalog>();
	const current = Promise.withResolvers<ModelServiceCatalog>();
	await fixture.show();
	await click(localService());
	await openCandidates();
	fixture.catalogQuery.mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise);
	await click(badge());
	await fixture.show({ sessionId: "second" });
	expect(badge()?.textContent).toBe("检测中");
	expect(document.querySelector('[role="listbox"]:not([aria-hidden="true"])')).toBeNull();
	await act(async () => { current.resolve({ ...fixture.value, candidates: [{ id: "current" }] }); });
	await act(async () => {
		if (outcome === "success") previous.resolve({ ...fixture.value, candidates: [{ id: "previous" }] });
		else previous.reject(new Error("旧会话请求失败"));
	});
	expect(badge()?.textContent).toBe("已连接");
	expect(document.querySelector('[role="listbox"]:not([aria-hidden="true"])')?.textContent).toBe("current");
});

it.each([
	["anthropic-messages", "anthropic-messages"], ["google-generative-ai", "google-generative-ai"],
	[undefined, "API 未设置"],
])("表单展示 %s 服务，保留通用设置并隐藏 OpenAI 专属控件", async (api, title) => {
	const content = JSON.stringify({ providers: { native: { api, models: [{ id: "m", reasoning: true }] } } });
	const send = await renderServices(content);
	expect(button("编辑服务 native")?.textContent).toContain(String(title));
	await click(button("编辑服务 native"));
	expect(document.querySelector('[role="combobox"][aria-label="API 协议"]')).not.toBeNull();
	expect(document.querySelector('input[aria-label="自定义API 协议"]')).toBeNull();
	await click("请求设置");
	expect(document.querySelector('input[aria-label="请求超时（毫秒）"]')).toBeNull();
	expect(document.querySelector('input[aria-label="重试次数"]')).toBeNull();
	expect(!!named("协议兼容")).toBe(api === "google-generative-ai");
	await click(button("编辑模型 m"));
	const entry = document.querySelector(".service-model");
	expect(document.querySelector('[role="combobox"][aria-label="思考格式"]')).toBeNull();
	expect(button("模型 API 协议")).toBeNull();
	expect(document.querySelector('[aria-label="模型 API 地址"]')).toBeNull();
	await click(named(api ? "协议兼容" : "协议兼容（需修复）", entry));
	expect(button("模型 API 协议")?.textContent).toBe(api ? "继承服务" : "请选择");
	expect(document.querySelector('[aria-label="模型 API 地址"]')).not.toBeNull();
	await click("思考等级映射");
	expect(document.querySelector<HTMLInputElement>('input[aria-label="opi high 对应的服务商值"]')?.placeholder).toBe("使用 SDK 默认映射");
	expect(document.querySelector<HTMLInputElement>('input[aria-label="最大输出 Token"]')?.placeholder).toBe("继承 SDK 输出预算");
	expectSaveEnabled(false);
	expect(send).not.toHaveBeenCalled();
});
