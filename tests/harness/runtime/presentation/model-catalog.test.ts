import { expect, it } from "vitest";
import { modelKey, modelSearch } from "../../../../src/harness/runtime/presentation/model-catalog.ts";
import { modelFixture } from "../../../helpers/snapshot-fixture.ts";

it("浏览目录按提供方和 rank 排列，同级保留目录顺序。搜索完整 ID 不受代理模型 rank 影响", () => {
	const models = [
		modelFixture({ provider: "proxy", id: "local/qwen", rank: -1 }),
		modelFixture({ provider: "local", id: "qwen", rank: 2 }),
		modelFixture({ provider: "local", id: "second" }),
		modelFixture({ provider: "local", id: "first", rank: 0 }),
	];
	expect(modelSearch("").catalog(models).map(modelKey)).toEqual(["local/second", "local/first", "local/qwen", "proxy/local/qwen"]);
	expect(modelSearch("LOCAL/QWEN").catalog(models).map(modelKey)).toEqual(["local/qwen", "proxy/local/qwen"]);
});
