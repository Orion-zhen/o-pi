import { act } from "react";
import { expect, it, vi } from "vitest";
import { parseModelsDocument } from "../../../../../../src/harness/models/config/document.ts";
import type { ConfigCommand } from "../../../../../../src/gui/frontend/connection/connection.ts";
import type { CatalogSession } from "../../../../../../src/gui/frontend/features/models/services/use-service-catalog.ts";
import type { ModelServiceCatalog } from "../../../../../../src/harness/runtime/presentation/config/model-services.ts";
import { deferred } from "../../../../../helpers/async.ts";
import { button, click, named, render, serviceQuery, View } from "./model-services-fixture.tsx";

it("手写配置中的模型 ID 重复时只能编辑源码，不能保存", async () => {
	const content = JSON.stringify({ providers: { local: { models: [{ id: "m" }, { id: "m" }] } } });
	const query = serviceQuery(content);
	const send = vi.fn<ConfigCommand>();
	await render(<View query={query} send={send} />);
	expect(document.querySelector<HTMLTextAreaElement>("textarea")?.defaultValue).toBe(content);
	expect(named("表单")?.disabled).toBe(true);
	expect(named("添加服务")).toBeUndefined();
	expect(button("编辑服务 local")).toBeNull();
	expect(document.querySelector('[role="alert"]')?.textContent).toContain("重复的模型 ID");
	expect(named("保存")?.disabled).toBe(true);
	expect(send).not.toHaveBeenCalled();
});

it("空配置可开始添加服务，切换到源码不会写入未添加的服务", async () => {
	const content = '{"providers":{}}';
	await render(<View query={serviceQuery(content)} send={vi.fn<ConfigCommand>()} />);
	await click(named("添加服务"));
	expect(document.querySelector('input[aria-label="服务 ID"]')).not.toBeNull();
	await click(named("models.json"));
	expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="模型服务 JSON"]')?.defaultValue).toBe(content);
	expect(named("保存")?.disabled).toBe(true);
});

it("保存和放弃修改保留模型展开位置，放弃恢复最近保存的思考能力", async () => {
	const content = JSON.stringify({ providers: { local: { api: "openai-completions", models: [{ id: "m" }] } } });
	await render(<View query={serviceQuery(content)} send={vi.fn<ConfigCommand>().mockResolvedValue(undefined)} />);
	await click(button("编辑服务 local"));
	await click(button("编辑模型 m"));
	await click(named("采样参数"));
	await click(button("思考能力"));
	await click(named("保存"));
	expect(named("采样参数")?.getAttribute("aria-expanded")).toBe("true");
	await click(button("思考能力"));
	await click(named("放弃"));
	expect(named("采样参数")?.getAttribute("aria-expanded")).toBe("true");
	expect(button("思考能力")?.getAttribute("aria-checked")).toBe("true");
});

it.each([undefined, false, true])("开关改回保存值 %s 后不再保存，默认值不显示重置按钮", async (authHeader) => {
	const content = JSON.stringify({ providers: { local: { api: "openai-completions", baseUrl: "http://localhost/v1", authHeader } } });
	const query = serviceQuery(content);
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View query={query} send={send} />);
	await click(button("编辑服务 local"));
	await click(named("请求设置"));
	expect(named("保存")?.disabled).toBe(true);
	expect(!!button("重置强制 Bearer 认证")).toBe(authHeader === true);
	await click(button("强制 Bearer 认证"));
	expect(named("保存")?.disabled).toBe(false);
	expect(!!button("重置强制 Bearer 认证")).toBe(authHeader !== true);
	await click(button("强制 Bearer 认证"));
	expect(named("保存")?.disabled).toBe(true);
	expect(send).not.toHaveBeenCalled();
	await click(named("models.json"));
	expect(document.querySelector<HTMLTextAreaElement>("textarea")?.defaultValue).toBe(content);
	expect(named("保存")?.disabled).toBe(true);
});

it("一个字段改回原值不会清除其他字段的待保存修改", async () => {
	const content = '{\n// 保留注释\n"providers":{"local":{"api":"openai-completions"}}\n}';
	const query = serviceQuery(content);
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View query={query} send={send} />);
	await click(button("编辑服务 local"));
	await click(named("协议兼容"));
	await click(button("服务端存储"));
	await click(named("请求设置"));
	await click(button("强制 Bearer 认证"));
	await click(button("强制 Bearer 认证"));
	expect(named("保存")?.disabled).toBe(false);
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModelServices") throw new Error("未保存模型服务");
	expect(action.original).toBe(content);
	expect(action.content).toContain("// 保留注释");
	expect(parseModelsDocument(action.content).providers.local).toEqual({ api: "openai-completions", compat: { supportsStore: false } });
	expect(named("保存")?.disabled).toBe(true);
	await click(button("服务端存储"));
	expect(named("保存")?.disabled).toBe(false);
	await click(button("服务端存储"));
	expect(named("保存")?.disabled).toBe(true);
});

it("改回默认值不同于已保存值时隐藏重置按钮，但仍需保存", async () => {
	const content = JSON.stringify({ providers: { local: { api: "openai-completions", authHeader: true } } });
	const query = serviceQuery(content);
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View query={query} send={send} />);
	await click(button("编辑服务 local"));
	await click(named("请求设置"));
	await click(button("强制 Bearer 认证"));
	expect(button("重置强制 Bearer 认证")).toBeNull();
	expect(named("保存")?.disabled).toBe(false);
	await click(named("保存"));
	expect(send).toHaveBeenCalledOnce();
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModelServices") throw new Error("未保存模型服务");
	expect(action.original).toBe(content);
	expect(JSON.parse(action.content).providers.local.authHeader).toBeUndefined();
	expect(named("保存")?.disabled).toBe(true);
});

const badge = () => document.querySelector<HTMLButtonElement>(".service-connection");
function connectionFixture() {
	const content = JSON.stringify({ providers: { local: {
		api: "openai-completions", baseUrl: "http://localhost/v1", apiKey: "local", models: [{ id: "m" }],
	} } });
	const value: ModelServiceCatalog = {
		candidates: [{ id: "m", contextWindow: 8192 }, { id: "remote" }], reloadRequired: false,
		connection: { status: "connected", httpStatus: 200, checkedAt: Date.now(), latencyMs: 12 },
	};
	return {
		query: serviceQuery(content),
		catalogQuery: vi.fn<CatalogSession["query"]>().mockResolvedValue(value), send: vi.fn<ConfigCommand>().mockResolvedValue(undefined), value,
	};
}

it("收起的服务自动检测但不修改草稿，点击 badge 重测不会展开，表单复用候选", async () => {
	const fixture = connectionFixture();
	await render(<View {...fixture} sessionId="first" />);
	expect(badge()?.textContent).toBe("已连接");
	expect(badge()?.getAttribute("data-tone")).toBe("success");
	expect(button("编辑服务 local")?.getAttribute("aria-expanded")).toBe("false");
	expect(named("保存")?.disabled).toBe(true);
	expect(fixture.catalogQuery).toHaveBeenCalledOnce();
	await click(badge());
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(2);
	expect(button("编辑服务 local")?.getAttribute("aria-expanded")).toBe("false");
	expect(named("保存")?.disabled).toBe(true);
	await click(button("编辑服务 local"));
	expect(button("编辑服务 local")?.getAttribute("aria-expanded")).toBe("true");
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(2);
	await click(named("添加模型"));
	await act(async () => document.querySelector<HTMLInputElement>('[aria-label="模型 ID"]')?.click());
	expect(document.querySelector('[role="option"]')?.textContent).toBe("remote");
	const pending = deferred<ModelServiceCatalog>();
	fixture.catalogQuery.mockReturnValueOnce(pending.promise);
	await click(named("重新获取"));
	expect(badge()?.textContent).toBe("检测中");
	expect(named("重新获取")?.disabled).toBe(true);
	expect(document.querySelector('[role="option"]')?.textContent).toBe("remote");
	await act(async () => { pending.resolve(fixture.value); });
	expect(badge()?.textContent).toBe("已连接");
});

it("连接草稿只在点击后检测，保存后显示待重载，重载后自动更新状态", async () => {
	const fixture = connectionFixture();
	await render(<View {...fixture} sessionId="first" />);
	await click(button("编辑服务 local"));
	await click(named("请求设置"));
	await click(button("强制 Bearer 认证"));
	expect(badge()?.textContent).toBe("待保存");
	expect(badge()?.getAttribute("aria-disabled")).toBe("false");
	expect(fixture.catalogQuery).toHaveBeenCalledOnce();
	await click(named("获取模型"));
	const draft = fixture.catalogQuery.mock.calls[1]?.[0].draft;
	expect(draft).toMatchObject({ authHeader: true });
	expect(draft).not.toHaveProperty("models");
	expect(badge()?.textContent).toBe("已连接");
	expect(document.querySelector(".service-form")?.textContent).toContain("1 个可添加的候选模型");
	expect(fixture.send).not.toHaveBeenCalled();
	fixture.catalogQuery.mockResolvedValueOnce({ ...fixture.value, reloadRequired: true });
	await click(named("保存"));
	expect(badge()?.textContent).toBe("已连接");
	expect(document.querySelector(".service-form > .service-tag")?.textContent).toBe("待重载");
	await click(named("添加模型"));
	await act(async () => document.querySelector<HTMLInputElement>('[aria-label="模型 ID"]')?.click());
	expect(document.querySelector('[role="option"]')?.textContent).toBe("remote");
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(3);
	await render(<View {...fixture} sessionId="first" revision={1} ready={false} />);
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(3);
	expect(badge()?.getAttribute("aria-disabled")).toBe("true");
	await render(<View {...fixture} sessionId="first" revision={1} ready />);
	expect(badge()?.textContent).toBe("已连接");
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(4);
});

it("会话未就绪或正在检测时，两个重试入口都禁用，就绪变化不重复检测", async () => {
	const fixture = connectionFixture();
	const pending = deferred<ModelServiceCatalog>();
	fixture.catalogQuery.mockReturnValueOnce(pending.promise);
	await render(<View {...fixture} sessionId="first" ready={false} />);
	await click(button("编辑服务 local"));
	const expectRetryDisabled = (disabled: boolean) => {
		expect(badge()?.getAttribute("aria-disabled")).toBe(String(disabled));
		expect((named("获取模型") ?? named("重新获取"))?.disabled).toBe(disabled);
	};
	expectRetryDisabled(true);
	await click(badge());
	expect(fixture.catalogQuery).not.toHaveBeenCalled();
	await render(<View {...fixture} sessionId="first" ready />);
	expect(badge()?.textContent).toBe("检测中");
	expectRetryDisabled(true);
	await act(async () => { pending.resolve(fixture.value); });
	expectRetryDisabled(false);
	await render(<View {...fixture} sessionId="first" ready={false} />);
	expectRetryDisabled(true);
	await render(<View {...fixture} sessionId="first" ready />);
	expectRetryDisabled(false);
	expect(fixture.catalogQuery).toHaveBeenCalledOnce();
	await click(named("重新获取"));
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(2);
	expect(badge()?.textContent).toBe("已连接");
});

it("仅模型配置待重载时保留连接状态，表单单独提示重载", async () => {
	const fixture = connectionFixture();
	fixture.catalogQuery.mockResolvedValue({ ...fixture.value, reloadRequired: true });
	await render(<View {...fixture} sessionId="first" />);
	expect(badge()?.textContent).toBe("已连接");
	await click(button("编辑服务 local"));
	expect(document.querySelector(".service-form > .service-tag")?.textContent).toBe("待重载");
});

it.each([
	["unavailable", "未检测", "未找到服务配置"],
	["unconfigured", "未配置认证", "请先配置认证"],
] as const)("%s 检测结果决定提示", async (status, label, message) => {
	const fixture = connectionFixture();
	fixture.catalogQuery.mockResolvedValue({ ...fixture.value, candidates: [], connection: { status } });
	await render(<View {...fixture} sessionId="first" />);
	expect(badge()?.textContent).toBe(label);
	await click(button("编辑服务 local"));
	expect(document.querySelector(".service-form")?.textContent).toContain(message);
	expect(document.querySelector(".service-form > .service-tag")).toBeNull();
});

it("待重载提示独立于草稿检测，添加全部候选后不再提示选择", async () => {
	const fixture = connectionFixture();
	fixture.catalogQuery.mockResolvedValue({ ...fixture.value, reloadRequired: true });
	await render(<View {...fixture} sessionId="first" />);
	await click(button("编辑服务 local"));
	await click(named("请求设置"));
	await click(button("强制 Bearer 认证"));
	const reload = () => document.querySelector(".service-form > .service-tag")?.textContent;
	expect(reload()).toBe("待重载");
	await click(named("获取模型"));
	expect(reload()).toBe("待重载");
	await click(named("添加模型"));
	await act(async () => document.querySelector<HTMLInputElement>('[aria-label="模型 ID"]')?.click());
	await click(document.querySelector('[role="option"]'));
	await act(async () => document.querySelector(".service-add")?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
	expect(document.querySelector(".service-models")?.textContent).toContain("候选模型已全部添加");
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(2);
});

it("查询失败显示安全文案，手动重试恢复连接状态", async () => {
	const fixture = connectionFixture();
	fixture.catalogQuery.mockRejectedValueOnce(new Error("sk-secret"));
	await render(<View {...fixture} sessionId="first" />);
	expect(badge()?.textContent).toBe("检测失败");
	await click(button("编辑服务 local"));
	expect(document.querySelector(".service-form")?.textContent).toContain("获取候选模型失败，可重试或手动填写模型 ID");
	expect(document.body.textContent).not.toContain("sk-secret");
	await render(<View {...fixture} sessionId="first" ready={false} />);
	await render(<View {...fixture} sessionId="first" ready />);
	expect(fixture.catalogQuery).toHaveBeenCalledOnce();
	await click(named("重新获取"));
	expect(badge()?.textContent).toBe("已连接");
	expect(document.querySelector(".service-form")?.textContent).not.toContain("获取候选模型失败");
});

it("无会话显示未检测，不发起请求", async () => {
	const fixture = connectionFixture();
	await render(<View {...fixture} />);
	expect(badge()?.textContent).toBe("未检测");
	await click(badge());
	expect(fixture.catalogQuery).not.toHaveBeenCalled();
	await render(<View {...fixture} sessionId="first" />);
	expect(badge()?.textContent).toBe("已连接");
	expect(fixture.catalogQuery).toHaveBeenCalledOnce();
});

it("在途检测不能覆盖连接草稿的待保存状态", async () => {
	const fixture = connectionFixture();
	const pending = deferred<ModelServiceCatalog>();
	fixture.catalogQuery.mockReturnValueOnce(pending.promise);
	await render(<View {...fixture} sessionId="first" />);
	expect(badge()?.textContent).toBe("检测中");
	await click(button("编辑服务 local"));
	await click(named("请求设置"));
	await click(button("强制 Bearer 认证"));
	await act(async () => { pending.resolve(fixture.value); });
	expect(badge()?.textContent).toBe("待保存");
	expect(button("强制 Bearer 认证")?.getAttribute("aria-checked")).toBe("true");
	await click(named("放弃"));
	expect(badge()?.textContent).toBe("已连接");
	expect(fixture.catalogQuery).toHaveBeenCalledTimes(2);
});

it("服务拒绝认证后显示失败提示，重试成功后恢复连接状态", async () => {
	const fixture = connectionFixture();
	fixture.catalogQuery.mockResolvedValueOnce({ ...fixture.value, candidates: [], connection: {
		status: "auth-failed", checkedAt: Date.now(), latencyMs: 10, httpStatus: 401,
	} });
	await render(<View {...fixture} sessionId="first" />);
	expect(badge()?.textContent).toBe("认证失败");
	expect(badge()?.getAttribute("data-tone")).toBe("error");
	await click(button("编辑服务 local"));
	expect(document.querySelector(".service-form")?.textContent).toContain("获取候选模型失败，可重试或手动填写模型 ID");
	await click(named("重新获取"));
	expect(badge()?.textContent).toBe("已连接");
});

it.each(["success", "failure"] as const)("切换会话清除旧候选，旧检测的 %s 不覆盖新会话", async (outcome) => {
	const fixture = connectionFixture();
	const previous = Promise.withResolvers<ModelServiceCatalog>();
	const current = deferred<ModelServiceCatalog>();
	await render(<View {...fixture} sessionId="first" />);
	await click(button("编辑服务 local"));
	await click(named("添加模型"));
	await act(async () => document.querySelector<HTMLInputElement>('[aria-label="模型 ID"]')?.click());
	expect(document.querySelector('[role="option"]')?.textContent).toBe("remote");
	fixture.catalogQuery.mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise);
	await click(badge());
	await render(<View {...fixture} sessionId="second" />);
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
	const query = serviceQuery(content);
	const send = vi.fn<ConfigCommand>();
	await render(<View query={query} send={send} />);
	expect(button("编辑服务 native")?.textContent).toContain(String(title));
	await click(button("编辑服务 native"));
	expect(document.querySelector('[role="combobox"][aria-label="API 协议"]')).not.toBeNull();
	expect(document.querySelector('input[aria-label="自定义API 协议"]')).toBeNull();
	await click(named("请求设置"));
	expect(document.querySelector('input[aria-label="请求超时（毫秒）"]')).toBeNull();
	expect(document.querySelector('input[aria-label="重试次数"]')).toBeNull();
	await click(button("编辑模型 m"));
	expect(document.querySelector('[role="combobox"][aria-label="思考格式"]')).toBeNull();
	expect(named("协议兼容")).toBeUndefined();
	await click(named("思考等级映射"));
	expect(document.querySelector<HTMLInputElement>('input[aria-label="opi high 对应的服务商值"]')?.placeholder).toBe("使用 SDK 默认映射");
	expect(document.querySelector<HTMLInputElement>('input[aria-label="最大输出 Token"]')?.placeholder).toBe("继承 SDK 输出预算");
	expect(named("保存")?.disabled).toBe(true);
	expect(send).not.toHaveBeenCalled();
});
