import { act } from "react";
import { expect, it, vi } from "vitest";
import type { SessionProtocols } from "../../../../../../src/protocol/config/model-services.ts";
import { parseModelsDocument } from "../../../../../../src/harness/models/config/document.ts";
import { button as serviceButton, click } from "../../../forms/form-fixture.ts";
import { expectSaveEnabled, expectSourceBlocked, input, saveConfig, source } from "../../../forms/settings-fixture.tsx";
import { expand, model, modelButton as button, openModel, renderServices, serviceFixture, serviceQueries } from "./model-services-fixture.tsx";

const field = (label: string) => model().querySelector(`[role="combobox"][aria-label="${label}"]`);
const radioValue = (label: string) => model().querySelector(`[role="radiogroup"][aria-label="${label}"] [role="radio"][aria-checked="true"]`)?.closest("label")?.textContent;
const local = { api: "openai-completions", baseUrl: "http://localhost/v1" };

it("模型默认值忽略同名覆盖，启用图片输入只修改模型定义", async () => {
	const modelOverrides = { m: { reasoning: true, maxTokens: 8192, compat: { supportsStore: false } } };
	const save = await openModel({ ...local, models: [{ id: "m" }], modelOverrides });
	expect(button("思考能力")?.getAttribute("aria-checked")).toBe("false");
	expect(model().querySelector<HTMLInputElement>('input[aria-label="最大输出 Token"]')?.value).toBe("");
	await expand("协议兼容");
	expect(field("模型 API 协议")?.textContent).toBe("继承服务");
	expect(button("服务端存储")?.getAttribute("aria-checked")).toBe("true");
	expectSaveEnabled(false);
	await click(button("image"));
	expect((await save()).provider).toEqual({ ...local, models: [{ id: "m", input: ["text", "image"] }], modelOverrides });
});

it("无会话时服务和模型沿用 SDK 的聊天协议，不把继承值写入配置", async () => {
	const config = { models: [{ id: "m" }] };
	const save = await openModel(config, "m", "openai");
	await expand("协议兼容");
	expect(field("模型 API 协议")?.textContent).toBe("继承 SDK");
	expect(button("Developer 角色")?.getAttribute("aria-checked")).toBe("true");
	expect(model().querySelector<HTMLInputElement>('input[aria-label="最大输出 Token"]')?.placeholder).toBe("不限制（由服务端决定）");
	await click(button("思考能力"));
	expect((await save()).provider).toEqual({ models: [{ id: "m", reasoning: true }] });
});

function protocolFixture(content = JSON.stringify({ providers: { openai: { models: [{ id: "m" }] } } })) {
	const { render, send } = serviceFixture(content);
	const load = vi.fn<() => Promise<SessionProtocols>>();
	const query = serviceQueries(async () => { throw new Error("不可检测"); }, load);
	const show = (modelServicesRevision = 0) => render({ query, snapshot: { sessionId: "session", modelServicesRevision, canSubmit: false } });
	return { render, send, load, show };
}

async function editInheritedModel() {
	await click(serviceButton("编辑服务 openai"));
	await click(serviceButton("编辑模型 m"));
	await click(button("思考能力"));
	await expand("协议兼容");
	expect(field("模型 API 协议")?.textContent).toBe("继承 SDK");
	expectSaveEnabled(true);
}

it("读取会话协议期间暂停表单保存，不借用内置协议，读取完成后保留草稿", async () => {
	const { render, send, load, show } = protocolFixture();
	await render();
	await editInheritedModel();
	const pending = Promise.withResolvers<SessionProtocols>();
	load.mockReturnValue(pending.promise);
	await show();
	expectSaveEnabled(false);
	expect(document.querySelector('.settings-module [role="status"]')?.textContent).toContain("读取");
	expect(serviceButton("模型 API 协议")?.textContent).not.toBe("继承 SDK");
	await act(async () => pending.resolve({ openai: { chat: "openai-completions", apis: {} } }));
	expect(button("独立 reasoning_effort 参数")?.getAttribute("aria-checked")).toBe("true");
	const saved = await saveConfig(send, "saveModelServices");
	expect(parseModelsDocument(saved.content).providers.openai?.models).toEqual([{ id: "m", reasoning: true }]);
});

it("会话协议读取失败显示错误并阻止提交，手动重试后按目录重新判断继承", async () => {
	const { load, show } = protocolFixture();
	load.mockResolvedValueOnce({ openai: { chat: "openai-completions", apis: {} } })
		.mockRejectedValueOnce(new Error("目录不可用")).mockResolvedValueOnce({ openai: { apis: {} } });
	await show();
	await editInheritedModel();
	await show(1);
	expect(document.querySelector('[role="alert"]')?.textContent).toContain("目录不可用");
	expect(serviceButton("模型 API 协议")?.textContent).not.toBe("继承 SDK");
	expectSaveEnabled(false);
	await click("重试");
	expect(field("模型 API 协议")?.getAttribute("aria-invalid")).toBe("true");
	expectSaveEnabled(false);
	await click("models.json");
	expect(parseModelsDocument(source().value).providers.openai?.models).toEqual([{ id: "m", reasoning: true }]);
});

it("会话协议读取失败时仍能在源码中修复块注释并保存配置", async () => {
	const original = '/* 本地服务 */\n' + JSON.stringify({ providers: { local } });
	const { send, load, show } = protocolFixture(original);
	load.mockRejectedValue(new Error("目录不可用"));
	await show();
	expectSourceBlocked();
	expect(source().disabled).toBe(false);
	expectSaveEnabled(false);
	const content = original.replace("/* 本地服务 */", "// 本地服务");
	await input(content);
	expect(await saveConfig(send, "saveModelServices")).toEqual({ original, content });
});

it("会话目录的同名协议优先于内置默认协议，保存时不丢失协议选项", async () => {
	const { render, send } = serviceFixture(JSON.stringify({ providers: { openai: { models: [{ id: "m", reasoning: true }] } } }));
	await render({ snapshot: { sessionId: "session", modelServicesRevision: 0, canSubmit: true }, query: serviceQueries(
		async () => ({ connection: { status: "unconfigured" }, candidates: [], reloadRequired: false }),
		async () => ({ openai: { chat: "openai-responses", apis: { "chat:m": "openai-completions" } } }),
	) });
	await click(serviceButton("编辑服务 openai"));
	await click(serviceButton("编辑模型 m"));
	await click("请求设置");
	await click(serviceButton("强制 Bearer 认证"));
	await expand("协议兼容");
	const effort = button("独立 reasoning_effort 参数");
	expect(effort?.getAttribute("aria-checked")).toBe("true");
	await click(effort);
	expectSaveEnabled(true);
	const action = await saveConfig(send, "saveModelServices");
	expect(parseModelsDocument(action.content).providers.openai?.models).toEqual([
		{ id: "m", reasoning: true, compat: { supportsReasoningEffort: false } },
	]);
});

it("网关未就绪也能继承当前目录的协议，切换会话后不借用其他网关的定义", async () => {
	const gateway = "https://one.test/v1";
	const { render } = serviceFixture(JSON.stringify({ providers: { custom: {
		oauth: "radius", baseUrl: gateway, models: [{ id: "m", type: "image" }],
	} } }));
	const show = (address: string) => render({ snapshot: { sessionId: address, modelServicesRevision: 0, canSubmit: false },
		query: serviceQueries(async () => { throw new Error("不可检测"); }, async () => ({ custom: { gateway: address, apis: { "image:m": "pi-image" } } })),
	});
	await show(gateway);
	await click(serviceButton("编辑服务 custom"));
	await click(serviceButton("编辑模型 图片 m"));
	expect(field("模型 API 协议")?.textContent).toBe("继承 SDK 同名模型");
	await show("https://two.test/v1");
	expect(field("模型 API 协议")?.getAttribute("aria-invalid")).toBe("true");
});

it("重置模型输出上限和思考格式后恢复服务地址对应的协议默认值", async () => {
	const definition = { id: "m", reasoning: true, compat: { supportsStore: true } };
	const save = await openModel({ ...local, baseUrl: "https://api.deepseek.com/v1",
		models: [{ ...definition, maxTokens: 8192, compat: { ...definition.compat, thinkingFormat: "qwen" } }] });
	const input = model().querySelector<HTMLInputElement>('input[aria-label="最大输出 Token"]');
	expect(input?.value).toBe("8192");
	await click(button("重置最大输出 Token"));
	expect(input?.value).toBe("");
	expect(field("思考格式")?.textContent).toBe("qwen");
	await click(button("重置思考格式"));
	expect(field("思考格式")?.textContent).toBe("deepseek");
	await expand("协议兼容");
	expect(radioValue("输出上限字段")).toBe("max_tokens");
	expect(button("服务端存储")?.getAttribute("aria-checked")).toBe("true");
	expect((await save()).provider?.models).toEqual([definition]);
});

it.each(["google-generative-ai", "google-vertex"])("%s 模型兼容配置重置后继承服务，保留原始请求参数", async (api) => {
	const compat = { thinkingConfig: "level", requiresToolCallId: true } as const;
	const definition = { id: "m", samplingParams: { custom: { raw: "  a\nb  " } } };
	const save = await openModel({ ...local, api, compat, models: [{ ...definition, compat: { thinkingConfig: "budget" } }] });
	await expand("协议兼容");
	expect(field("思考配置")?.textContent).toBe("budget");
	expect(button("要求工具调用 ID")?.getAttribute("aria-checked")).toBe("true");
	await click(button("重置思考配置"));
	expect(field("思考配置")?.textContent).toBe("level");
	await click(button("要求工具调用 ID"));
	expect((await save()).provider).toEqual({ ...local, api, compat, models: [{ ...definition, compat: { requiresToolCallId: false } }] });
});

it("System One 分类定义继承服务配置，保存时保留未知字段、请求头和同名覆盖", async () => {
	const classifier = { id: "m", type: "classifier", api: "typesafe-system-one", contextWindow: 4096,
		compat: { imageInput: "images" }, headers: { Token: "!echo $KEY", Raw: "  原文\n\t  " }, custom: { request: "raw" } };
	const config = { ...local, compat: { imageInput: "assets", sendImageOptInHeader: true, custom: 1 }, models: [classifier],
		modelOverrides: { m: { name: "聊天" } }, imageModelOverrides: { m: { name: "图片" } },
		classifierModelOverrides: { m: { compat: { imageInput: "state-image-urls", sendImageOptInHeader: false, other: 42 } } } };
	const original = "// 保留原文\n" + JSON.stringify({ providers: { local: config } });
	const send = await renderServices(original);
	await click(serviceButton("编辑服务 local"));
	await click("分类兼容");
	expect(serviceButton("图片输入格式")?.textContent).toBe("assets");
	await click(serviceButton("编辑模型 分类 m"));
	expect(field("图片输入格式")?.textContent).toBe("images");
	await click(button("重置图片输入格式"));
	expect(field("图片输入格式")?.textContent).toBe("assets");
	expect(button("发送图片授权请求头")?.getAttribute("aria-checked")).toBe("true");
	await click(button("发送图片授权请求头"));
	const action = await saveConfig(send, "saveModelServices");
	expect(action.original).toBe(original);
	expect(action.content).toContain("// 保留原文");
	expect(parseModelsDocument(action.content).providers.local).toEqual({
		...config, models: [{ ...classifier, compat: { sendImageOptInHeader: false } }],
	});
});

it("模型定义的输入单价重置为 0，保留其他单价、阶梯和图片定价", async () => {
	const rates = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
	const cost = { ...rates, imageOutput: 30, tiers: [{ ...rates, inputTokensAbove: 200000, input: 6 }] };
	const modelOverrides = { m: { cost: { input: 1 } } };
	const save = await openModel({ ...local, models: [{ id: "m", cost }], modelOverrides });
	await expand("计费");
	const input = model().querySelector<HTMLInputElement>('input[aria-label="输入单价"]');
	expect(input?.value).toBe("3");
	await click(button("重置输入单价"));
	expect(input?.value).toBe("0");
	expect((await save()).provider).toEqual({ ...local, models: [{ id: "m", cost: { ...cost, input: 0 } }], modelOverrides });
});

it("模型显式配置等于默认值时不显示字段重置按钮", async () => {
	await openModel({ ...local, models: [{ id: "m", name: "m", contextWindow: 128000, input: ["text"], reasoning: false,
		compat: { thinkingFormat: "openai", maxTokensField: "max_completion_tokens", supportsStore: true } }] });
	await expand("协议兼容");
	for (const label of ["模型名称", "上下文 Token", "输入类型", "思考能力", "思考格式", "输出上限字段", "服务端存储"]) {
		expect(button(`重置${label}`), label).toBeNull();
	}
});
