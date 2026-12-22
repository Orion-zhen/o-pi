import { expect, it } from "vitest";
import { click } from "../../../forms/form-fixture.ts";
import { expectSaveEnabled } from "../../../forms/settings-fixture.tsx";
import { expand, model, modelButton as button, openModel } from "./model-services-fixture.tsx";

const input = (level: string) => model().querySelector<HTMLInputElement>(`input[aria-label="opi ${level} 对应的服务商值"]`);
const row = (level: string) => button(`在 opi 中启用 ${level}`)?.closest("tr");
const local = { api: "openai-completions", baseUrl: "http://localhost/v1", models: [{ id: "m", reasoning: true }] };

it("开关模板启用 max 只显示请求行为，重置后恢复不可选", async () => {
	await openModel({ ...local, compat: { thinkingFormat: "qwen-chat-template" } });
	await expand("思考等级映射", "协议兼容");
	expect(button("独立 reasoning_effort 参数")?.disabled).toBe(true);
	expect(row("off")?.textContent).toContain("关闭思考");
	expect(button("在 opi 中启用 max")?.getAttribute("aria-checked")).toBe("false");
	await click(button("在 opi 中启用 max"));
	expect(button("在 opi 中启用 max")?.getAttribute("aria-checked")).toBe("true");
	expect(row("max")?.textContent).toContain("开启思考");
	expect(input("max")).toBeNull();
	expectSaveEnabled(true);
	await click(button("恢复 max 默认映射"));
	expect(button("在 opi 中启用 max")?.getAttribute("aria-checked")).toBe("false");
	expectSaveEnabled(false);
});

it("DeepSeek 开启独立参数后可编辑等级映射，off 不出现无效输入", async () => {
	const save = await openModel({ ...local, compat: { supportsReasoningEffort: false, thinkingFormat: "deepseek" } });
	await expand("思考等级映射", "协议兼容");
	expect(input("high")).toBeNull();
	await click(button("独立 reasoning_effort 参数"));
	expect(input("high")?.disabled).toBe(false);
	expect(input("high")?.placeholder).toBe("high");
	expect(input("off")).toBeNull();
	expect((await save()).provider?.models).toEqual([{ id: "m", reasoning: true, compat: { supportsReasoningEffort: true } }]);
});

it("Responses 模型重置定义中的映射后使用协议默认值，不读取或改写同名覆盖", async () => {
	const definition = { id: "m", api: "openai-responses", reasoning: true };
	const modelOverrides = { m: { thinkingLevelMap: { high: "other" } } };
	const save = await openModel({ ...local, models: [{ ...definition, thinkingLevelMap: { high: "custom" } }], modelOverrides });
	await expand("协议兼容", "思考等级映射");
	expect(button("思考格式")).toBeNull();
	expect(button("独立 reasoning_effort 参数")).toBeNull();
	expect(input("high")?.value).toBe("custom");
	expect(input("off")?.placeholder).toBe("none");
	await click(button("恢复默认映射"));
	expect(input("high")?.value).toBe("");
	expect(input("high")?.placeholder).toBe("high");
	expect((await save()).provider).toEqual({ ...local, models: [definition], modelOverrides });
});

it("模型继承服务模板的等级参数，off 默认不发送等级值", async () => {
	await openModel({ ...local, compat: { thinkingFormat: "chat-template", chatTemplateKwargs: { effort: { $var: "thinking.effort" } } },
		modelOverrides: { m: { compat: { thinkingFormat: "qwen-chat-template" } } } });
	expect(model().querySelector('tr[aria-label="effort"]')?.textContent).toContain("继承");
	await expand("思考等级映射");
	expect(input("off")?.placeholder).toBe("不发送等级值");
	expect(input("high")?.placeholder).toBe("high");
});

it("未开启思考能力时禁用等级设置但保留重置入口", async () => {
	const save = await openModel({ ...local, models: [{ id: "m", defaultThinkingLevel: "high", thinkingLevelMap: { high: "custom" } }] });
	await expand("思考等级映射", "协议兼容");
	for (const label of ["默认思考等级", "独立 reasoning_effort 参数", "在 opi 中启用 high"])
		expect(button(label)?.disabled, label).toBe(true);
	expect(input("high")?.disabled).toBe(true);
	await click(button("恢复 high 默认映射"));
	await click(button("重置默认思考等级"));
	const { provider } = await save();
	expect(provider).not.toHaveProperty("models.0.defaultThinkingLevel");
	expect(provider).not.toHaveProperty("models.0.thinkingLevelMap.high");
});
