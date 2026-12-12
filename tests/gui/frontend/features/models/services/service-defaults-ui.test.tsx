import { act, useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { DraftFields, DraftProvider } from "../../../../../../src/gui/frontend/features/models/services/model-settings.ts";
import { parseModelsDocument } from "../../../../../../src/harness/models/config/document.ts";
import { editModelsDocument } from "../../../../../../src/gui/frontend/features/models/services/service-draft.ts";
import { TooltipProvider } from "../../../../../../src/gui/frontend/ui/tooltip.tsx";
import { ServiceCompat } from "../../../../../../src/gui/frontend/features/models/services/service-compat.tsx";
import { serviceCompatSettings } from "../../../../../../src/gui/frontend/features/models/services/compat-settings.ts";
import { ServiceModels } from "../../../../../../src/gui/frontend/features/models/services/service-models.tsx";
import { useReactFixture } from "../../../../helpers/react-fixture.ts";

const render = useReactFixture();
beforeEach(() => {
	vi.stubGlobal("HTMLFormElement", window.HTMLFormElement);
	vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
	vi.stubGlobal("cancelAnimationFrame", clearTimeout);
});
const field = (label: string) => document.querySelector(`[role="combobox"][aria-label="${label}"]`);
const radioValue = (label: string) => document.querySelector(`[role="radiogroup"][aria-label="${label}"] [role="radio"][aria-checked="true"]`)?.closest("label")?.textContent;
const toggle = (label: string) => document.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`);
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const expand = async (label: string) => act(async () => {
	[...document.querySelectorAll<HTMLButtonElement>("button")].find((entry) => entry.textContent === label)?.click();
});

it("表单直接选中实际值，渲染不把默认值写入草稿", async () => {
	const change = vi.fn();
	const provider: DraftProvider = { api: "openai-completions", baseUrl: "http://localhost/v1", models: [{ id: "m" }] };
	await render(<TooltipProvider><ServiceModels providerId="local" provider={provider} candidates={[]} disabled={false} change={change} /></TooltipProvider>);
	await act(async () => button("编辑模型 m")?.click());
	expect(toggle("思考能力")?.getAttribute("aria-checked")).toBe("false");
	expect(button("text")?.getAttribute("aria-pressed")).toBe("true");
	expect(button("image")?.getAttribute("aria-pressed")).toBe("false");
	expect(field("默认思考等级")?.textContent).toBe("不指定");
	const maxTokens = document.querySelector<HTMLInputElement>('input[aria-label="最大输出 Token"]');
	expect(maxTokens?.value).toBe("");
	expect(maxTokens?.placeholder).toBe("不限制（由服务端决定）");
	await expand("协议兼容");
	expect(field("思考格式")?.textContent).toBe("openai");
	expect(radioValue("输出上限字段")).toBe("max_completion_tokens");
	expect(toggle("Developer 角色")?.getAttribute("aria-checked")).toBe("false");
	for (const label of ["服务端存储", "独立 reasoning_effort 参数"]) {
		expect(toggle(label)?.getAttribute("aria-checked")).toBe("true");
		expect(field(label)).toBeNull();
	}
	expect(field("思考传递方式")).toBeNull();
	expect(field("思考编码")).toBeNull();
	expect(change).not.toHaveBeenCalled();
	expect(button("重置思考能力")).toBeNull();
	await act(async () => button("image")?.click());
	expect(change).toHaveBeenLastCalledWith(["models", 0, "input"], ["text", "image"]);
});

it("模型覆盖继承模型定义及服务，服务地址改变后立即更新", async () => {
	const provider: DraftProvider = { api: "openai-completions", baseUrl: "https://api.deepseek.com/v1",
		models: [{ id: "m", reasoning: true, input: ["text", "image"], maxTokens: 8192, compat: { supportsStore: true } }],
		modelOverrides: { m: { api: "openai-responses", baseUrl: "https://other.test/v1" } } };
	const view = () => <TooltipProvider><ServiceModels providerId="local" provider={provider} candidates={[]} disabled={false} change={vi.fn()} /></TooltipProvider>;
	await render(view());
	await act(async () => button("编辑模型 m")?.click());
	await expand("协议兼容");
	expect(document.querySelector<HTMLInputElement>('input[aria-label="最大输出 Token"]')?.placeholder).toBe("继承：8192");
	expect(toggle("思考能力")?.getAttribute("aria-checked")).toBe("true");
	expect(button("text")?.getAttribute("aria-pressed")).toBe("true");
	expect(button("image")?.getAttribute("aria-pressed")).toBe("true");
	expect(field("思考格式")?.textContent).toBe("deepseek");
	expect(radioValue("输出上限字段")).toBe("max_tokens");
	expect(toggle("服务端存储")?.getAttribute("aria-checked")).toBe("true");
	provider.baseUrl = "http://localhost/v1";
	await render(view());
	expect(field("思考格式")?.textContent).toBe("openai");
	expect(radioValue("输出上限字段")).toBe("max_completion_tokens");
});

async function openModel(model: DraftFields & { id: string }, override: DraftFields) {
	const local = { api: "openai-completions", baseUrl: "http://localhost/v1", models: [model], modelOverrides: { [model.id]: override } };
	function View() {
		const [content, setContent] = useState(JSON.stringify({ providers: { local } }));
		const provider = parseModelsDocument(content).providers.local;
		if (!provider) throw new Error("缺少服务");
		return <TooltipProvider><ServiceModels providerId="local" provider={provider} candidates={[]} disabled={false}
			change={(path, value) => setContent((current) => editModelsDocument(current, ["providers", "local", ...path], value))} />
			<output>{content}</output></TooltipProvider>;
	}
	await render(<View />);
	await act(async () => button(`编辑模型 ${model.id}`)?.click());
	return () => parseModelsDocument(document.querySelector("output")?.textContent ?? "").providers.local;
}

const pricedModel = { id: "m", cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } };

it("重置最后一项单价覆盖后恢复模型定价", async () => {
	const read = await openModel(pricedModel, { cost: { input: 1 } });
	await expand("计费");
	await act(async () => button("重置输入单价")?.click());
	expect(radioValue("价格来源")).toBe("继承");
	expect(read()).not.toHaveProperty("modelOverrides.m.cost");
	expect(read()?.models).toEqual([pricedModel]);
});

it("重置输入单价时保留 JSON 中配置的阶梯和图片定价", async () => {
	const advanced = { imageOutput: 30, tiers: [{ ...pricedModel.cost, inputTokensAbove: 200000, input: 6 }] };
	const read = await openModel(pricedModel, { cost: { input: 1, ...advanced } });
	await expand("计费");
	await act(async () => button("重置输入单价")?.click());
	expect(document.querySelector<HTMLInputElement>('input[aria-label="输入单价"]')?.value).toBe("3");
	expect(read()?.modelOverrides).toEqual({ m: { cost: advanced } });
});

it("重置覆盖层的输出上限和思考格式，恢复模型定义而不改写它", async () => {
	const model = { id: "m", compat: { thinkingFormat: "qwen" } } as const;
	const read = await openModel(model, { maxTokens: 8192, compat: { thinkingFormat: "openai" } });
	const input = document.querySelector<HTMLInputElement>('input[aria-label="最大输出 Token"]');
	expect(input?.value).toBe("8192");
	await act(async () => button("重置最大输出 Token")?.click());
	expect(input?.value).toBe("");
	expect(input?.placeholder).toBe("不限制（由服务端决定）");
	expect(field("思考格式")?.textContent).toBe("openai");
	await act(async () => button("重置思考格式")?.click());
	expect(field("思考格式")?.textContent).toBe("qwen");
	const saved = read();
	expect(saved?.models).toEqual([model]);
	expect(saved).not.toHaveProperty("modelOverrides.m.maxTokens");
	expect(saved).not.toHaveProperty("modelOverrides.m.compat.thinkingFormat");
});

it("显式配置等于默认值时，文本、选项和模型整体不显示重置按钮", async () => {
	const provider: DraftProvider = { api: "openai-completions", models: [{ id: "m", maxTokens: 8192 }], modelOverrides: { m: {
		name: "m", contextWindow: 128000, maxTokens: 8192, input: ["text"], reasoning: false,
		compat: { thinkingFormat: "openai", maxTokensField: "max_completion_tokens", supportsStore: true },
	} } };
	await render(<TooltipProvider><ServiceModels providerId="local" provider={provider} candidates={[]} disabled={false} change={vi.fn()} /></TooltipProvider>);
	await act(async () => button("编辑模型 m")?.click());
	await expand("协议兼容");
	for (const label of ["模型名称", "上下文 Token", "最大输出 Token", "输入类型", "思考能力", "思考格式", "输出上限字段", "服务端存储"]) {
		expect(button(`重置${label}`), label).toBeNull();
	}
	expect(button("还原模型设置 m")).toBeNull();
});

it("内置模型覆盖不显示新模型的默认值，显式值仍可重置", async () => {
	const provider: DraftProvider = { modelOverrides: { "claude-sonnet-4-6": { contextWindow: 128000, reasoning: false, thinkingLevelMap: { max: null } } } };
	const change = vi.fn();
	await render(<TooltipProvider><ServiceModels providerId="anthropic" provider={provider} candidates={[]} disabled={false} change={change} /></TooltipProvider>);
	await act(async () => button("编辑模型 claude-sonnet-4-6")?.click());
	expect(document.querySelector<HTMLInputElement>('input[aria-label="上下文 Token"]')?.placeholder).toBe("继承 SDK");
	expect(button("重置上下文 Token")).not.toBeNull();
	expect(button("重置思考能力")).not.toBeNull();
	expect(button("还原模型设置 claude-sonnet-4-6")).not.toBeNull();
	await expand("思考等级映射");
	expect(button("恢复 max 默认映射")).not.toBeNull();
	await act(async () => button("重置上下文 Token")?.click());
	expect(change).toHaveBeenLastCalledWith(["modelOverrides", "claude-sonnet-4-6", "contextWindow"], undefined);
});

it("OpenRouter 下的不同模型名不会启用 Developer 角色", async () => {
	const provider: DraftProvider = { api: "openai-completions", baseUrl: "https://openrouter.ai/api/v1", models: [{ id: "openai/m" }, { id: "other/m" }] };
	await render(<TooltipProvider><ServiceCompat settings={serviceCompatSettings("local", provider)} disabled={false} change={vi.fn()} /></TooltipProvider>);
	await expand("协议兼容");
	const control = toggle("Developer 角色");
	expect(control?.getAttribute("aria-checked")).toBe("false");
	expect(control?.getAttribute("aria-describedby")).toBeNull();
});
