import { expect, it } from "vitest";
import { click } from "../../../forms/form-fixture.ts";
import { expectSaveEnabled } from "../../../forms/settings-fixture.tsx";
import { expand, model, modelButton as button, openModel } from "./model-services-fixture.tsx";

const field = (label: string) => model().querySelector(`[role="combobox"][aria-label="${label}"]`);
const radioValue = (label: string) => model().querySelector(`[role="radiogroup"][aria-label="${label}"] [role="radio"][aria-checked="true"]`)?.closest("label")?.textContent;
const local = { api: "openai-completions", baseUrl: "http://localhost/v1" };

it("模型显示默认值，启用图片输入只保存输入类型", async () => {
	const save = await openModel({ ...local, models: [{ id: "m" }] });
	expect(button("思考能力")?.getAttribute("aria-checked")).toBe("false");
	expect(button("text")?.getAttribute("aria-pressed")).toBe("true");
	expect(button("image")?.getAttribute("aria-pressed")).toBe("false");
	expect(field("默认思考等级")?.textContent).toBe("不指定");
	expect(model().querySelector<HTMLInputElement>('input[aria-label="最大输出 Token"]')?.placeholder).toBe("不限制（由服务端决定）");
	await expand("协议兼容");
	expect(field("思考格式")?.textContent).toBe("openai");
	expect(radioValue("输出上限字段")).toBe("max_completion_tokens");
	expect(button("Developer 角色")?.getAttribute("aria-checked")).toBe("false");
	expect(button("服务端存储")?.getAttribute("aria-checked")).toBe("true");
	expect(button("独立 reasoning_effort 参数")?.getAttribute("aria-checked")).toBe("true");
	expectSaveEnabled(false);
	await click(button("image"));
	expect((await save()).provider).toEqual({ ...local, models: [{ id: "m", input: ["text", "image"] }] });
});

it("模型覆盖继承模型定义和服务地址对应的协议默认值", async () => {
	await openModel({ ...local, baseUrl: "https://api.deepseek.com/v1",
		models: [{ id: "m", reasoning: true, input: ["text", "image"], maxTokens: 8192, compat: { supportsStore: true } }],
		modelOverrides: { m: { name: "DeepSeek" } } });
	await expand("协议兼容");
	expect(model().querySelector<HTMLInputElement>('input[aria-label="最大输出 Token"]')?.placeholder).toBe("继承：8192");
	expect(button("思考能力")?.getAttribute("aria-checked")).toBe("true");
	expect(button("image")?.getAttribute("aria-pressed")).toBe("true");
	expect(field("思考格式")?.textContent).toBe("deepseek");
	expect(radioValue("输出上限字段")).toBe("max_tokens");
	expect(button("服务端存储")?.getAttribute("aria-checked")).toBe("true");
});

const pricedModel = { id: "m", cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } };

it("重置最后一项单价覆盖后恢复模型定价", async () => {
	const save = await openModel({ ...local, models: [pricedModel], modelOverrides: { m: { cost: { input: 1 } } } });
	await expand("计费");
	await click(button("重置输入单价"));
	expect(radioValue("价格来源")).toBe("继承");
	const { provider } = await save();
	expect(provider).not.toHaveProperty("modelOverrides.m.cost");
	expect(provider?.models).toEqual([pricedModel]);
});

it("重置输入单价时保留 JSON 中配置的阶梯和图片定价", async () => {
	const advanced = { imageOutput: 30, tiers: [{ ...pricedModel.cost, inputTokensAbove: 200000, input: 6 }] };
	const save = await openModel({ ...local, models: [pricedModel], modelOverrides: { m: { cost: { input: 1, ...advanced } } } });
	await expand("计费");
	await click(button("重置输入单价"));
	expect(model().querySelector<HTMLInputElement>('input[aria-label="输入单价"]')?.value).toBe("3");
	expect((await save()).provider?.modelOverrides).toEqual({ m: { cost: advanced } });
});

it("重置覆盖层的输出上限和思考格式，恢复模型定义而不改写它", async () => {
	const definition = { id: "m", compat: { thinkingFormat: "qwen" } } as const;
	const save = await openModel({ ...local, models: [definition], modelOverrides: { m: { maxTokens: 8192, compat: { thinkingFormat: "openai" } } } });
	const input = model().querySelector<HTMLInputElement>('input[aria-label="最大输出 Token"]');
	expect(input?.value).toBe("8192");
	await click(button("重置最大输出 Token"));
	expect(input?.value).toBe("");
	expect(input?.placeholder).toBe("不限制（由服务端决定）");
	expect(field("思考格式")?.textContent).toBe("openai");
	await click(button("重置思考格式"));
	expect(field("思考格式")?.textContent).toBe("qwen");
	const { provider } = await save();
	expect(provider?.models).toEqual([definition]);
	expect(provider).not.toHaveProperty("modelOverrides.m.maxTokens");
	expect(provider).not.toHaveProperty("modelOverrides.m.compat.thinkingFormat");
});

it("显式配置等于默认值时，文本、选项和模型整体不显示重置按钮", async () => {
	await openModel({ ...local, models: [{ id: "m", maxTokens: 8192 }], modelOverrides: { m: {
		name: "m", contextWindow: 128000, maxTokens: 8192, input: ["text"], reasoning: false,
		compat: { thinkingFormat: "openai", maxTokensField: "max_completion_tokens", supportsStore: true },
	} } });
	await expand("协议兼容");
	for (const label of ["模型名称", "上下文 Token", "最大输出 Token", "输入类型", "思考能力", "思考格式", "输出上限字段", "服务端存储"]) {
		expect(button(`重置${label}`), label).toBeNull();
	}
	expect(button("还原模型设置 m")).toBeNull();
});

it("内置模型覆盖可单独重置上下文并保留思考设置", async () => {
	const id = "claude-sonnet-4-6";
	const save = await openModel({ modelOverrides: { [id]: { contextWindow: 128000, reasoning: false, thinkingLevelMap: { max: null } } } }, id, "anthropic");
	expect(model().querySelector<HTMLInputElement>('input[aria-label="上下文 Token"]')?.placeholder).toBe("继承 SDK");
	expect(button("重置思考能力")).not.toBeNull();
	expect(button(`还原模型设置 ${id}`)).not.toBeNull();
	await expand("思考等级映射");
	expect(button("恢复 max 默认映射")).not.toBeNull();
	await click(button("重置上下文 Token"));
	expect((await save()).provider?.modelOverrides).toEqual({ [id]: { reasoning: false, thinkingLevelMap: { max: null } } });
});
