import { act, useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { ServiceModels } from "../../../../../../src/gui/frontend/features/models/services/service-models.tsx";
import { TooltipProvider } from "../../../../../../src/gui/frontend/ui/tooltip.tsx";
import { editModelsDocument } from "../../../../../../src/gui/frontend/features/models/services/service-draft.ts";
import { parseModelsDocument } from "../../../../../../src/harness/model-services/document.ts";
import { useReactFixture } from "../../../../helpers/react-fixture.ts";

const render = useReactFixture();
beforeEach(() => {
	vi.stubGlobal("HTMLFormElement", window.HTMLFormElement);
	vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
});
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const row = (name: string) => document.querySelector(`tr[aria-label="${name}"]`);
const source = () => document.querySelector("output")?.textContent ?? "";

function ModelForm({ initial }: { initial: string }) {
	const [content, setContent] = useState(initial);
	const provider = parseModelsDocument(content).providers.local;
	if (!provider) throw new Error("缺少服务");
	return <TooltipProvider><ServiceModels providerId="local" provider={provider} candidates={[]} disabled={false}
		change={(path, value) => setContent((current) => editModelsDocument(current, ["providers", "local", ...path], value))} />
		<output>{content}</output></TooltipProvider>;
}

it.each([
	["chat-template", "chatTemplateKwargs"],
	["baseten", "chatTemplateArgs"],
] as const)("%s 快捷添加和删除只修改模型参数，不改写服务模板", async (thinkingFormat, key) => {
	const compat = { thinkingFormat, [key]: { enable_thinking: { $var: "thinking.enabled" } } };
	await render(<ModelForm initial={JSON.stringify({ providers: { local: { api: "openai-completions", compat, models: [{ id: "m" }] } } })} />);
	await act(async () => button("编辑模型 m")?.click());
	expect(row("enable_thinking")?.textContent).toContain("继承");
	await act(async () => button("添加 reasoning_effort")?.click());
	expect(parseModelsDocument(source()).providers.local).toMatchObject({ compat, models: [{ compat: { [key]: { reasoning_effort: { $var: "thinking.effort" } } } }] });
	await act(async () => button("删除参数 reasoning_effort")?.click());
	const saved = parseModelsDocument(source()).providers.local;
	expect(saved?.compat).toEqual(compat);
	expect(saved).not.toHaveProperty(`models.0.compat.${key}`);
});

it("重置模板覆盖后显示继承值，保留其他模型参数和注释", async () => {
	const compat = { thinkingFormat: "chat-template", chatTemplateKwargs: { enable_thinking: { $var: "thinking.enabled" } } };
	const model = { id: "m", compat: { chatTemplateKwargs: { enable_thinking: false, custom: "value" } } };
	await render(<ModelForm initial={"// 自定义模板\n" + JSON.stringify({ providers: { local: { api: "openai-completions", compat, models: [model] } } })} />);
	await act(async () => button("编辑模型 m")?.click());
	expect(row("enable_thinking")?.textContent).toContain("已覆盖");
	await act(async () => button("重置参数 enable_thinking")?.click());
	expect(row("enable_thinking")?.textContent).toContain("继承");
	expect(parseModelsDocument(source()).providers.local?.models).toEqual([{ id: "m", compat: { chatTemplateKwargs: { custom: "value" } } }]);
	await act(async () => button("重置chatTemplateKwargs")?.click());
	expect(parseModelsDocument(source()).providers.local).not.toHaveProperty("models.0.compat.chatTemplateKwargs");
	expect(source()).toContain("// 自定义模板");
});
