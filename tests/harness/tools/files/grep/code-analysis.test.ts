import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { AnalyzeCode } from "../../../../../src/harness/workspace/code-index/types.ts";
import { grepWorkspaceFiles } from "../../../../helpers/grep-tool.ts";
import { createGrepTestContext, expectGrepSuccess } from "./fixtures.ts";

const testContext = createGrepTestContext();

describe("grep code analysis", () => {
	it("存在正文命中时只增强命中文件，不解析词法相关文件", async () => {
		await writeFile(path.join(testContext.workspace, "hit.ts"), "export const exact = 'Authentication Flow';\n");
		await writeFile(path.join(testContext.workspace, "related.ts"), "export function related() { return flow(authentication); }\n");
		let targets: readonly string[] = [];
		const analyzeCode: AnalyzeCode = async (input) => {
			targets = input.targets.map((target) => target.path);
			return undefined;
		};

		const result = await analyzeGrep("Authentication Flow", analyzeCode);
		expect(result.regions.map((region) => region.path)).toEqual(["hit.ts"]);
		expect(targets).toEqual(["hit.ts"]);
	});

	it("bare CR 正文不提供给 LSP，保留文本命中", async () => {
		await writeFile(path.join(testContext.workspace, "target.ts"), "export function Target() {\r  return true;\r}\r");
		let supplied = false;
		const result = await analyzeGrep("Target", async (input) => {
			supplied = await input.load("target.ts") !== undefined;
			return undefined;
		});
		expect(supplied).toBe(false);
		expect(result.regions).toMatchObject([{ kind: "text", match_lines: [1] }]);
	});

	it("分析期间文件变化不替换本次查询已加载的快照", async () => {
		const target = path.join(testContext.workspace, "target.ts");
		const original = "export function Target() {}\n";
		await writeFile(target, original);
		const reads: Array<string | undefined> = [];
		const result = await analyzeGrep("Target", async (input) => {
			reads.push((await input.load("target.ts"))?.text);
			await writeFile(target, "export const replaced = 1;\n");
			reads.push((await input.load("target.ts"))?.text);
			return undefined;
		});
		expect(reads).toEqual([original, original]);
		expect(result.regions).toMatchObject([{ symbol: "Target", match_lines: [1] }]);
	});

	it("没有 LSP 证据时，导入、同名引用和局部调用不提升定义等级", async () => {
		for (const file of ["engine.ts", "alternate.ts"]) {
			await writeFile(path.join(testContext.workspace, file), "export function Target() { return true; }\nexport const Token = 1;\n");
		}
		await writeFile(path.join(testContext.workspace, "consumer.ts"),
			"import { Target, Token } from './engine';\nexport function run() { const Target = () => false; return Target() + Token; }\n");
		const result = await analyzeGrep("Target|Token", async () => undefined);
		const definitions = result.regions.filter((region) => region.path === "engine.ts" || region.path === "alternate.ts");
		expect(definitions).toHaveLength(4);
		expect(definitions.every((region) => region.roles?.join(",") === "definition,defined")).toBe(true);
		expect(result.regions.every((region) => region.navigation === undefined)).toBe(true);
	});
});

async function analyzeGrep(query: string, analyzeCode: AnalyzeCode) {
	return expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query }, undefined, { lsp: { codeAnalysis: analyzeCode } }));
}
