import { expect, it } from "vitest";
import { click, expand, model, modelButton as button, named, openModel } from "./model-services-fixture.tsx";

const input = (level: string) => model().querySelector<HTMLInputElement>(`input[aria-label="opi ${level} 对应的服务商值"]`);
const row = (level: string) => button(`在 opi 中启用 ${level}`)?.closest("tr");
const local = { api: "openai-completions", models: [{ id: "m", reasoning: true }] };

it("开关模板启用 max 只显示请求行为，重置后恢复不可选", async () => {
	await openModel({ ...local, compat: { thinkingFormat: "qwen-chat-template" } });
	await expand("思考等级映射");
	await expand("协议兼容");
	expect(button("独立 reasoning_effort 参数")?.disabled).toBe(true);
	expect(row("off")?.textContent).toContain("关闭思考");
	expect(button("在 opi 中启用 max")?.getAttribute("aria-checked")).toBe("false");
	await click(button("在 opi 中启用 max"));
	expect(button("在 opi 中启用 max")?.getAttribute("aria-checked")).toBe("true");
	expect(row("max")?.textContent).toContain("开启思考");
	expect(input("max")).toBeNull();
	expect(named("保存")?.disabled).toBe(false);
	await click(button("恢复 max 默认映射"));
	expect(button("在 opi 中启用 max")?.getAttribute("aria-checked")).toBe("false");
	expect(named("保存")?.disabled).toBe(true);
});

it("DeepSeek 开启独立参数后可编辑等级映射，off 不出现无效输入", async () => {
	const save = await openModel({ ...local, compat: { supportsReasoningEffort: false, thinkingFormat: "deepseek" } });
	await expand("思考等级映射");
	await expand("协议兼容");
	expect(input("high")).toBeNull();
	await click(button("独立 reasoning_effort 参数"));
	expect(input("high")?.disabled).toBe(false);
	expect(input("high")?.placeholder).toBe("high");
	expect(input("off")).toBeNull();
	expect((await save()).provider?.models).toEqual([{ id: "m", reasoning: true, compat: { supportsReasoningEffort: true } }]);
});

it("模型指定 Responses 协议时只展示原生映射，覆盖层继承模型映射", async () => {
	await openModel({ ...local, models: [{ id: "m", api: "openai-responses", reasoning: true, thinkingLevelMap: { high: "custom" } }],
		modelOverrides: { m: { name: "本地模型" } } });
	await expand("协议兼容");
	await expand("思考等级映射");
	expect(button("思考格式")).toBeNull();
	expect(button("独立 reasoning_effort 参数")).toBeNull();
	expect(input("high")?.placeholder).toBe("custom");
	expect(input("off")?.placeholder).toBe("none");
	expect(named("保存")?.disabled).toBe(true);
});

it.each(["openai", "chat-template"] as const)("%s 未配置显式映射时提示不发送等级值", async (thinkingFormat) => {
	await openModel({ ...local, compat: { thinkingFormat, chatTemplateKwargs: { effort: { $var: "thinking.effort" } } } });
	await expand("思考等级映射");
	expect(input("off")?.placeholder).toBe("不发送等级值");
	expect(input("high")?.placeholder).toBe("high");
});

it("未开启思考能力时禁用等级设置但保留重置入口", async () => {
	const save = await openModel({ ...local, models: [{ id: "m", defaultThinkingLevel: "high", thinkingLevelMap: { high: "custom" } }] });
	await expand("思考等级映射");
	await expand("协议兼容");
	expect(button("默认思考等级")?.disabled).toBe(true);
	expect(button("独立 reasoning_effort 参数")?.disabled).toBe(true);
	expect(button("在 opi 中启用 high")?.disabled).toBe(true);
	expect(input("high")?.disabled).toBe(true);
	await click(button("恢复 high 默认映射"));
	await click(button("重置默认思考等级"));
	const { provider } = await save();
	expect(provider).not.toHaveProperty("models.0.defaultThinkingLevel");
	expect(provider).not.toHaveProperty("models.0.thinkingLevelMap.high");
});
