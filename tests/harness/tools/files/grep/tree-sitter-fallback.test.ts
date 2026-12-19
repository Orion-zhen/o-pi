import { describe, expect, it, vi } from "vitest";
import { createGrepTestContext } from "./fixtures.ts";

vi.mock("../../../../../src/harness/platform/syntax-tree/loader.ts", () => ({
	loadGrammar: async () => { throw new Error("runtime unavailable"); },
}));

const { seed, grep } = createGrepTestContext();

describe("grep without tree-sitter", () => {
	it("受支持语言在 Tree-sitter runtime 缺失时安全降级", async () => {
		await seed("target.ts", [
			"export function RemoteSymbol() {",
			"  throw new Error('fatal authentication token failure');",
			"}",
		].join("\n"));

		const region = { path: "target.ts", kind: "text" };
		expect(await grep("RemoteSymbol")).toMatchObject({
			regions: [{ ...region, matched_by: ["regex"], query_match: "verified", match_lines: [1] }],
		});
		expect(await grep("authentication failure")).toMatchObject({ regions: [{ ...region, matched_by: ["lexical"] }] });
	});
});
