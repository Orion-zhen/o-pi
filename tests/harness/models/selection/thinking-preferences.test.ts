import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";

import { ThinkingLevelPreferences } from "../../../../src/harness/models/selection/thinking-preferences.ts";

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

type BranchEntry = { type: "custom"; customType: string; data: unknown };

function createModel(id: string, provider = "provider"): Model<"openai-completions"> {
	return {
		id,
		name: id,
		api: "openai-completions",
		provider,
		baseUrl: "http://127.0.0.1/v1",
		reasoning: true,
		input: ["text"],
		cost: ZERO_COST,
		contextWindow: 128_000,
		maxTokens: 16_384,
	};
}

function createHarness(
	model: Model<Api>,
	initialLevel: ModelThinkingLevel,
	initialBranch: BranchEntry[] = [],
	normalize: (level: ModelThinkingLevel) => ModelThinkingLevel = (level) => level,
) {
	let currentLevel = initialLevel;
	let branch = [...initialBranch];
	const preferences = new ThinkingLevelPreferences({
		appendEntry(customType: string, data: unknown) {
			branch.push({ type: "custom", customType, data });
		},
		get thinkingLevel() { return currentLevel; },
		setThinkingLevel(level: ModelThinkingLevel) {
			currentLevel = normalize(level);
		},
	});
	return {
		preferences,
		restore: (selected = model) => preferences.restore(branch, selected),
		get level() { return currentLevel; },
		set level(value: ModelThinkingLevel) { currentLevel = value; },
		get branch() { return branch; },
		set branch(value: BranchEntry[]) { branch = [...value]; },
	};
}

function preference(model: Model<Api>, level: ModelThinkingLevel): BranchEntry {
	return {
		type: "custom",
		customType: "thinking-level-preference",
		data: { provider: model.provider, modelId: model.id, level },
	};
}

describe("thinking preferences extension", () => {
	it("按模型记忆原生 /thinking 选择并在模型切换后恢复", () => {
		const sol = createModel("sol", "openai-codex");
		const deepseek = createModel("deepseek", "opencode");
		const harness = createHarness(sol, "high");
		harness.restore();

		harness.preferences.selectModel(deepseek);
		harness.level = "xhigh";
		harness.preferences.selectLevel("xhigh", deepseek);

		// Pi 会在 model_select 前临时限制继承等级。该事件不能覆盖旧模型偏好。
		harness.level = "high";
		harness.preferences.selectLevel("high", sol);
		harness.preferences.selectModel(sol);
		expect(harness.level).toBe("high");

		harness.preferences.selectModel(deepseek);
		expect(harness.level).toBe("xhigh");
		expect(harness.branch.filter((entry) => entry.customType === "thinking-level-preference")).toEqual([
			preference(sol, "high"),
			preference(deepseek, "high"),
			preference(deepseek, "xhigh"),
		]);
	});

	it("从当前分支恢复偏好，并在 session_tree 后按新分支重建", () => {
		const sol = createModel("sol", "openai-codex");
		const deepseek = createModel("deepseek", "opencode");
		const harness = createHarness(sol, "medium", [preference(sol, "high")]);

		harness.restore();
		expect(harness.level).toBe("high");

		harness.branch = [preference(deepseek, "xhigh")];
		harness.level = "high";
		harness.restore(deepseek);
		expect(harness.level).toBe("xhigh");
	});

	it("历史偏好不再受支持时保存 Pi 限制后的实际等级", () => {
		const model = createModel("sol", "openai-codex");
		const harness = createHarness(model, "medium", [preference(model, "xhigh")], (level) => level === "xhigh" ? "high" : level);

		harness.restore();

		expect(harness.level).toBe("high");
		expect(harness.branch.at(-1)).toEqual(preference(model, "high"));
	});
});
