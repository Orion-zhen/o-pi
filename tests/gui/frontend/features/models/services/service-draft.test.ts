import { editJsonc } from "../../../../../../src/gui/frontend/forms/config-text.ts";
import { expect, it } from "vitest";
import { parseServiceDraft, serviceDraftChanged } from "../../../../../../src/gui/frontend/features/models/services/service-draft.ts";
import { emptyModelsDocument } from "../../../../../../src/harness/models/config/document.ts";
import { modelsConfigSchema } from "../../../../../../src/harness/models/config/schema.ts";
import { createModelsValidator } from "../../../../../../src/harness/models/config/validation.ts";

const validate = createModelsValidator(modelsConfigSchema);
const changed = (before: string, after: string) => serviceDraftChanged(
	parseServiceDraft(before, validate).value, parseServiceDraft(after, validate).value,
);
const provider = { api: "openai-completions", baseUrl: "http://localhost/v1", models: [{ id: "m" }] };
const document = (local: Record<string, unknown>) => JSON.stringify({ providers: { local } });
const edit = (content: string, path: (string | number)[], value: unknown) => editJsonc(content, ["providers", "local", ...path], value);

it("模型输出上限未填完时保留修改，改回继承值无需保存", () => {
	const original = document({ ...provider, models: [{ id: "m", maxTokens: 8192 }], modelOverrides: { m: {} } });
	const path = ["modelOverrides", "m", "maxTokens"];
	const incomplete = edit(original, path, "-");
	expect(changed(original, incomplete)).toBe(true);
	expect(changed(original, edit(incomplete, path, 4096))).toBe(true);
	expect(changed(original, edit(incomplete, path, 8192))).toBe(false);
});

it.each([
	["chat-template", "chatTemplateKwargs"], ["baseten", "chatTemplateArgs"],
])("%s 编辑继承的模板变量，取消 omitWhenOff 需保存，重置后无需保存", (thinkingFormat, key) => {
	const effort = { $var: "thinking.effort", omitWhenOff: true };
	const original = document({ ...provider, compat: { thinkingFormat, [key]: { effort } }, modelOverrides: { m: {} } });
	const path = ["modelOverrides", "m", "compat", key, "effort"];
	const edited = edit(original, path, { $var: "thinking.effort" });
	expect(changed(original, edited)).toBe(true);
	expect(changed(original, edit(edited, path, undefined))).toBe(false);
});

it("思考映射改回协议默认值无需保存，但新增等级和禁用已有等级仍需保存", () => {
	const original = document({ ...provider, api: "openai-responses", models: [{ id: "m", reasoning: true }] });
	const path = ["models", 0, "thinkingLevelMap"];
	const edited = edit(original, [...path, "high"], "custom");
	expect(changed(original, edited)).toBe(true);
	expect(changed(original, edit(edited, [...path, "high"], "high"))).toBe(false);
	expect(changed(original, edit(original, [...path, "high"], null))).toBe(true);
	expect(changed(original, edit(original, [...path, "xhigh"], "xhigh"))).toBe(true);
});

it("内置模型的上下文由 SDK 决定，不能把用户填的 128000 忽略为默认值", () => {
	const original = JSON.stringify({ providers: { anthropic: { modelOverrides: { "claude-sonnet-4-6": {} } } } });
	const path = ["providers", "anthropic", "modelOverrides", "claude-sonnet-4-6", "contextWindow"];
	const edited = editJsonc(original, path, 128000);
	expect(changed(original, edited)).toBe(true);
	expect(changed(original, editJsonc(edited, path, undefined))).toBe(false);
});

it("新增服务或模型后再删除，空容器不算修改", () => {
	const added = editJsonc(emptyModelsDocument, ["providers", "local"], provider);
	expect(changed(emptyModelsDocument, added)).toBe(true);
	expect(changed(emptyModelsDocument, editJsonc(added, ["providers", "local"], undefined))).toBe(false);
	const original = document({ api: "openai-completions", baseUrl: "http://localhost/v1" });
	const model = edit(original, ["models", 0], { id: "m" });
	expect(changed(original, model)).toBe(true);
	expect(changed(original, edit(model, ["models", 0], undefined))).toBe(false);
});
