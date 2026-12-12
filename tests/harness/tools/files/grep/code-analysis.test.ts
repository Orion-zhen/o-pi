import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { AnalyzeCode, CodeAuthority, CodeNavigation } from "../../../../../src/harness/workspace/code-index/types.ts";
import { formatCompactGrepResult } from "../../../../../src/harness/tools/files/grep/presenter.ts";
import { executeFile } from "../../../../helpers/file-invocation.ts";
import { LocalFileTools } from "../../../../../src/harness/tools/files/workspace/local-tools.ts";
import { lspOperations } from "../../../../helpers/lsp.ts";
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

	it("已确认的调用证据使定义优先，目录名不决定等级", async () => {
		await writeFile(path.join(testContext.workspace, "src.ts"), "export function Target() { return true; }\n");
		await writeFile(path.join(testContext.workspace, "tests.ts"), "export function Target() { return false; }\n");
		const result = await analyzeGrep("Target", codeAnalyzer([
			{ path: "src.ts", authority: "called" }, { path: "tests.ts", authority: "defined" },
		]));
		expect(result.regions).toMatchObject([
			{ path: "src.ts", roles: ["definition", "called"] },
			{ path: "tests.ts", roles: ["definition", "defined"] },
		]);
	});

	it("只有前四个区域附加两类导航，导航不计入正文命中", async () => {
		const navigation: CodeNavigation[] = [
			{ kind: "reference", source: "references", path: "a.ts", line: 1, column: 1 },
			{ kind: "caller", source: "hierarchy", path: "c.ts", line: 1, column: 1, ambiguous: true },
			{ kind: "caller", source: "hierarchy", path: "a.ts", line: 1, column: 1 },
			{ kind: "caller", source: "hierarchy", path: "b.ts", line: 1, column: 1 },
			{ kind: "callee", source: "definition", path: "d.ts", line: 1, column: 1 },
		];
		const files = Array.from({ length: 6 }, (_, index) => ({ path: `target-${index}.ts`, authority: "called" as const, navigation }));
		await Promise.all(files.map((file) => writeFile(path.join(testContext.workspace, file.path), "export function Target() {}\n")));
		const result = await analyzeGrep("Target", codeAnalyzer(files));
		for (const region of result.regions.slice(0, 4)) expect(region.navigation).toEqual([navigation[2], navigation[4]]);
		expect(result.regions.slice(4).every((region) => region.navigation === undefined)).toBe(true);
		expect(result.regions.every((region) => region.match_lines?.length === 1)).toBe(true);
		expect(formatCompactGrepResult(result).match(/caller: a.ts:1:1/gu)).toHaveLength(4);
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

	it("语义关系等级不污染跨调用复用的语法缓存", async () => {
		await writeFile(path.join(testContext.workspace, "engine.ts"), "export function Target() { return true; }\n");
		let available = true;
		const host = new LocalFileTools(lspOperations({ codeAnalysis: input => available
			? codeAnalyzer([{ path: "engine.ts", authority: "called" }])(input) : Promise.resolve(undefined),
		}));
		try {
			const search = () => executeFile(["grep", { query: "Target" }], { host, cwd: testContext.workspace, sessionId: "search" });
			expect(expectGrepSuccess(await search()).regions[0]?.roles).toEqual(["definition", "called"]);
			available = false;
			expect(expectGrepSuccess(await search()).regions[0]?.roles).toEqual(["definition", "defined"]);
		} finally { host.dispose(); }
	});
});

async function analyzeGrep(query: string, analyzeCode: AnalyzeCode) {
	return expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query }, undefined, { lsp: { codeAnalysis: analyzeCode } }));
}

function codeAnalyzer(files: readonly { path: string; authority: CodeAuthority; navigation?: readonly CodeNavigation[] }[]): AnalyzeCode {
	return async (input) => {
		const analyzed = await Promise.all(files.map(async (file) => {
			const document = await input.load(file.path);
			if (document === undefined) throw new Error(`missing analyzer document: ${file.path}`);
			const parsed = await input.syntax(document);
			return {
				selectedIds: parsed.units.map((unit) => `lsp:${unit.id}`),
				analysis: {
					...parsed,
					units: parsed.units.map((unit) => ({
						...unit, id: `lsp:${unit.id}`, authority: file.authority,
						symbol: { type: "document" as const, range: unit, selection: unit.syntax?.nameRange ?? unit },
						...(file.navigation === undefined ? {} : { navigation: [...file.navigation] }),
					})),
				},
			};
		}));
		return { results: input.targets.map((target) => {
			const file = analyzed.find((file) => file.analysis.path === target.path);
			return { coverage: { path: target.path, symbols: "ok" }, ...(file === undefined ? {} : { file }) };
		}) };
	};
}
