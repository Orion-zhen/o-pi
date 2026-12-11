import { expect, it } from "vitest";
import { configuredProvider } from "../../../src/harness/model-services/catalog.ts";
import { resolveModelScope } from "../../../src/harness/model-services/scope.ts";

it("模型范围保留声明顺序，区分裸 ID 歧义、带斜线的服务名和带方括号的模型名", () => {
	const provider = (ids: string[]) => ({ apiKey: "fixture", api: "openai-completions", baseUrl: "http://localhost", models: ids.map(id => ({ id })) });
	const available = [
		...configuredProvider("fixture", provider(["both", "long/one", "model[1m]", "model1", "fresh"]), undefined).getModels(),
		...configuredProvider("fixture/long", provider(["both", "one"]), undefined).getModels(),
	];
	const { scopedModels, diagnostics } = resolveModelScope(["fixture/long/one:high", "both", "model[1m]", "model1:unknown", "fixture/*:low", "absent"], available);
	expect(scopedModels.map(({ model, thinkingLevel }) => [model.provider, model.id, thinkingLevel])).toEqual([
		["fixture/long", "one", "high"], ["fixture", "both", undefined], ["fixture/long", "both", undefined],
		["fixture", "model[1m]", undefined], ["fixture", "model1", undefined], ["fixture", "fresh", "low"],
	]);
	expect(diagnostics.map(({ pattern, code }) => [pattern, code])).toEqual([
		["both", "ambiguous"], ["model1:unknown", "invalid-thinking-level"], ["absent", "no-match"],
	]);
});
