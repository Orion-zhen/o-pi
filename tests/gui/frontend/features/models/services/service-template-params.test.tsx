import { expect, it } from "vitest";
import { click } from "../../../forms/form-fixture.ts";
import { model, modelButton as button, openModel } from "./model-services-fixture.tsx";

const row = (name: string) => model().querySelector(`tr[aria-label="${name}"]`);

it.each([
	["chat-template", "chatTemplateKwargs"],
	["baseten", "chatTemplateArgs"],
] as const)("%s 快捷添加和删除只修改模型参数，不改写服务模板", async (thinkingFormat, key) => {
	const compat = { thinkingFormat, [key]: { enable_thinking: { $var: "thinking.enabled" } } };
	const save = await openModel({ api: "openai-completions", compat, models: [{ id: "m" }] });
	expect(row("enable_thinking")?.textContent).toContain("继承");
	await click(button("添加 reasoning_effort"));
	expect((await save()).provider).toMatchObject({ compat, models: [{ compat: { [key]: { reasoning_effort: { $var: "thinking.effort" } } } }] });
	await click(button("删除参数 reasoning_effort"));
	const { provider } = await save();
	expect(provider?.compat).toEqual(compat);
	expect(provider).not.toHaveProperty(`models.0.compat.${key}`);
});

it("重置模板覆盖后显示继承值，保留其他模型参数和注释", async () => {
	const compat = { thinkingFormat: "chat-template", chatTemplateKwargs: { enable_thinking: { $var: "thinking.enabled" } } } as const;
	const definition = { id: "m", compat: { chatTemplateKwargs: { enable_thinking: false, custom: "value" } } };
	const save = await openModel({ api: "openai-completions", compat, models: [definition] });
	expect(row("enable_thinking")?.textContent).toContain("已覆盖");
	await click(button("重置参数 enable_thinking"));
	expect(row("enable_thinking")?.textContent).toContain("继承");
	expect((await save()).provider?.models).toEqual([{ id: "m", compat: { chatTemplateKwargs: { custom: "value" } } }]);
	await click(button("重置chatTemplateKwargs"));
	const { provider, content } = await save();
	expect(provider).not.toHaveProperty("models.0.compat.chatTemplateKwargs");
	expect(content).toContain("// 模型配置");
});
