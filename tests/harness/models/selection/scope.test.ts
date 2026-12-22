import { expect, it } from "vitest";
import { configuredProvider } from "../../../../src/harness/models/catalog/provider.ts";
import { resolveModelScope } from "../../../../src/harness/models/selection/scope.ts";

it("模型范围保留声明顺序，区分裸 ID 歧义、带斜线的服务名和带方括号的模型名", () => {
	const provider = (ids: string[]) => ({ apiKey: "fixture", api: "openai-completions", baseUrl: "http://localhost", models: ids.map(id => ({ id })) });
	const available = [
		...configuredProvider("fixture", provider(["both", "long/one", "model[1m]", "model1", "fresh"]), undefined).provider.getModels(),
		...configuredProvider("fixture/long", provider(["both", "one"]), undefined).provider.getModels(),
	];
	const { scopedModels, diagnostics } = resolveModelScope(["fixture/long/one", "both", "model[1m]", "model1:high", "fixture/*", "absent"], available);
	expect(scopedModels.map(model => [model.provider, model.id])).toEqual([
		["fixture/long", "one"], ["fixture", "both"], ["fixture/long", "both"],
		["fixture", "model[1m]"], ["fixture", "model1"], ["fixture", "fresh"],
	]);
	expect(diagnostics.map(({ pattern, code }) => [pattern, code])).toEqual([
		["both", "ambiguous"], ["model1:high", "no-match"], ["absent", "no-match"],
	]);
});
