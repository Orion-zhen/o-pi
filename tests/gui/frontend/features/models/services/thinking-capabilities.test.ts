import { expect, it } from "vitest";
import { effortInput, expand, modelButton, openModel } from "./model-services-fixture.tsx";
import { capturePayload, loadProvider, providerConfig } from "../../../../../harness/models/fixtures.ts";
import { useModelServicesTestSetup } from "../../../../../harness/models/test-support.ts";

const temp = useModelServicesTestSetup();
const model = { id: "m", reasoning: true, thinkingLevelMap: { high: "medium", off: "none" } };

async function openMapping(provider: Record<string, unknown>, id = "gateway") {
	const fixture = await loadProvider(temp.path, provider, id);
	await openModel(provider, model.id, id);
	await expand("思考等级映射");
	return fixture;
}

it.each([
	{ format: "openai", effort: true, field: "reasoning_effort", off: true },
	{ format: "openrouter", effort: false, field: "reasoning.effort", off: true },
	{ format: "deepseek", effort: true, field: "reasoning_effort", off: false },
	{ format: "together", effort: true, field: "reasoning_effort", off: false },
	{ format: "zai", effort: true, field: "reasoning_effort", off: false },
	{ format: "qwen", effort: true, field: "reasoning_effort", off: false },
	{ format: "string-thinking", effort: false, field: "thinking", off: true },
])("配置 $format 后，设置页映射与实际开关思考请求一致", async ({ format, effort, field, off }) => {
	const provider = providerConfig({ compat: { thinkingFormat: format, supportsReasoningEffort: effort }, models: [model] });
	const fixture = await openMapping(provider);
	expect(effortInput("high")?.value).toBe("medium");
	expect(await capturePayload(fixture, { reasoning: "high" })).toHaveProperty(field, "medium");
	expect(effortInput("off")?.value).toBe(off ? "none" : undefined);
	const payload = await capturePayload(fixture);
	if (off) expect(payload).toHaveProperty(field, "none");
	else expect(payload).not.toHaveProperty(field);
});

it("Ant Ling 默认使用 DeepSeek 思考开关，不发送独立等级值", async () => {
	const config = providerConfig({ baseUrl: "https://api.ant-ling.com/v1", models: [model] });
	const fixture = await openMapping(config);
	expect(modelButton("思考格式")?.textContent).toBe("deepseek");
	expect(effortInput("high")).toBeNull();
	const on = await capturePayload(fixture, { reasoning: "high" });
	expect(on).toMatchObject({ thinking: { type: "enabled" } });
	expect(on).not.toHaveProperty("reasoning_effort");
	expect(await capturePayload(fixture)).toMatchObject({ thinking: { type: "disabled" } });
});

it.each([
	{ thinkingFormat: "chat-template", key: "chatTemplateKwargs", field: "chat_template_kwargs" },
	{ thinkingFormat: "baseten", key: "chatTemplateArgs", field: "chat_template_args" },
])("$thinkingFormat 继承模板参数，关闭思考时省略 effort", async ({ thinkingFormat, key, field }) => {
	const provider = providerConfig({
		compat: { thinkingFormat, supportsReasoningEffort: false, [key]: { enabled: { $var: "thinking.enabled" } } },
		models: [{ ...model, compat: { [key]: { effort: { $var: "thinking.effort", omitWhenOff: true } } } }],
		modelOverrides: { m: { compat: { [key]: { custom: "kept" } } } },
	});
	const fixture = await openMapping(provider);
	expect(effortInput("high")?.value).toBe("medium");
	expect(effortInput("off")).toBeNull();
	expect(await capturePayload(fixture, { reasoning: "high" })).toHaveProperty(field, { enabled: true, effort: "medium", custom: "kept" });
	expect(await capturePayload(fixture)).toHaveProperty(field, { enabled: false, custom: "kept" });
});

it("Together 按地址识别，只启用思考开关", async () => {
	const fixture = await openMapping(providerConfig({ baseUrl: "https://api.together.xyz/v1", models: [model] }));
	expect(effortInput("high")).toBeNull();
	const payload = await capturePayload(fixture, { reasoning: "high" });
	expect(payload).toMatchObject({ reasoning: { enabled: true } });
	expect(payload).not.toHaveProperty("reasoning_effort");
});

it("Together 模型覆盖格式后开放等级映射", async () => {
	const fixture = await openMapping(providerConfig({ baseUrl: "https://api.together.xyz/v1", models: [{ ...model, compat: {
		thinkingFormat: "chat-template", chatTemplateKwargs: { effort: { $var: "thinking.effort" } },
	} }] }));
	expect(effortInput("high")?.value).toBe("medium");
	expect(await capturePayload(fixture, { reasoning: "high" })).toHaveProperty("chat_template_kwargs.effort", "medium");
});

it.each(["gateway", "github-copilot"])("%s Responses 的显示默认值与实际请求一致", async (id) => {
	const provider = providerConfig({ api: "openai-responses", models: [{ id: "m", reasoning: true }] }, id);
	const fixture = await openMapping(provider, id);
	expect(effortInput("high")?.placeholder).toBe("high");
	expect(await capturePayload(fixture, { reasoning: "high" })).toHaveProperty("reasoning.effort", "high");
	const off = effortInput("off");
	const payload = await capturePayload(fixture);
	if (id === "github-copilot") {
		expect(off).toBeNull();
		expect(payload).not.toHaveProperty("reasoning.effort");
	} else {
		expect(off?.placeholder).toBe("none");
		expect(payload).toHaveProperty("reasoning.effort", "none");
	}
});
