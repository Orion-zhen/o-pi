import { beforeEach, describe, expect, it, vi } from "vitest";
import { lspOperations } from "../../../../helpers/lsp.ts";
import type { AnalyzeCode } from "../../../../../src/harness/workspace/code-index/types.ts";
import { createGrepTestContext } from "./fixtures.ts";

const codeAnalysis = vi.fn<AnalyzeCode>();
const { seed, grep } = createGrepTestContext(lspOperations({ codeAnalysis }));
beforeEach(() => { codeAnalysis.mockReset().mockResolvedValue(undefined); });

describe("grep code analysis", () => {
	it("存在正文命中时只增强命中文件，不解析词法相关文件", async () => {
		await seed("hit.ts", "export const exact = 'Authentication Flow';\n");
		await seed("related.ts", "export function related() { return flow(authentication); }\n");
		const result = await grep("Authentication Flow");
		expect(result.regions.map((region) => region.path)).toEqual(["hit.ts"]);
		expect(codeAnalysis.mock.calls.flatMap(([input]) => input.targets.map(target => target.path))).toEqual(["hit.ts"]);
	});

	it("bare CR 正文不提供给 LSP，保留文本命中", async () => {
		await seed("target.ts", "export function Target() {\r  return true;\r}\r");
		let supplied = false;
		codeAnalysis.mockImplementation(async input => {
			supplied = await input.load("target.ts") !== undefined;
			return undefined;
		});
		const result = await grep("Target");
		expect(supplied).toBe(false);
		expect(result.regions).toMatchObject([{ kind: "text", match_lines: [1] }]);
	});

	it("分析期间文件变化不替换本次查询已加载的快照", async () => {
		const original = "export function Target() {}\n";
		await seed("target.ts", original);
		const reads: Array<string | undefined> = [];
		codeAnalysis.mockImplementation(async (input) => {
			reads.push((await input.load("target.ts"))?.text);
			await seed("target.ts", "export const replaced = 1;\n");
			reads.push((await input.load("target.ts"))?.text);
			return undefined;
		});
		const result = await grep("Target");
		expect(reads).toEqual([original, original]);
		expect(result.regions).toMatchObject([{ symbol: "Target", match_lines: [1] }]);
	});

	it("没有 LSP 证据时，导入、同名引用和局部调用不提升定义等级", async () => {
		for (const file of ["engine.ts", "alternate.ts"]) {
			await seed(file, "export function Target() { return true; }\nexport const Token = 1;\n");
		}
		await seed("consumer.ts", "import { Target, Token } from './engine';\nexport function run() { const Target = () => false; return Target() + Token; }\n");
		const result = await grep("Target|Token");
		const definitions = result.regions.filter((region) => region.path === "engine.ts" || region.path === "alternate.ts");
		expect(definitions).toHaveLength(4);
		expect(definitions.every((region) => region.roles?.join(",") === "definition,defined")).toBe(true);
		expect(result.regions.every((region) => region.navigation === undefined)).toBe(true);
	});
});
