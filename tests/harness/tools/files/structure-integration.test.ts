import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { executeFile, invokeFile } from "../../../helpers/file-invocation.ts";
import type { ReadFileSuccess } from "../../../../src/harness/tools/files/read/types.ts";
import type { ToolOutcome } from "../../../../src/harness/tools/files/shared/result.ts";
import { expectSuccess } from "./result-fixtures.ts";
import type { GrepSuccess } from "../../../../src/harness/tools/files/grep/types.ts";
import { formatCompactGrepResult } from "../../../../src/harness/tools/files/grep/presenter.ts";
import { lspOperations } from "../../../helpers/lsp.ts";
import { reply, useAnalysisFixture } from "./analysis-fixtures.ts";

const text = [
	"/** docs */",
	"function outer(",
	"  values: string[],",
	") {",
	"  function inner() {",
	"    return work();",
	"  }",
	"  return values.map((value) => {",
	"    return inner() + value;",
	"  });",
	"}",
].join("\n");
const outer = {
	name: "outer", kind: 12 as const,
	range: { start: { line: 0, character: 0 }, end: { line: 10, character: 1 } },
	selectionRange: { start: { line: 1, character: 9 }, end: { line: 1, character: 14 } },
};

const { file, seed, useConfig, open, start } = useAnalysisFixture(outer);

function toolsFor(path: string, runtime = open()) {
	return {
		read: (lines?: string, signal?: AbortSignal) => invokeFile(["read", { path, ...(lines !== undefined && { lines }) }], {
			...runtime, ...(signal && { signal }),
		}),
		grep: async (query: string) => expectSuccess(await executeFile(["grep", { query }], runtime)),
	};
}

async function setup(...options: Parameters<typeof start>) {
	await seed("code.ts", text);
	const { server, runtime } = await start(...options);
	return { server, ...toolsFor("code.ts", runtime) };
}

function expectAnonymousCallback(result: GrepSuccess) {
	expect(result.regions).toHaveLength(1);
	expect(result.regions[0]).toMatchObject({
		start_line: 8, end_line: 10, enclosing_symbol: "outer", context: "return values.map((value) => {",
	});
	expect(result.regions[0]?.symbol).toBeUndefined();
}

function readDetails({ details }: { details: ToolOutcome<ReadFileSuccess> }) {
	if (!("segments" in details)) throw new Error(`read failed: ${JSON.stringify(details)}`);
	return details;
}

describe("shared read/grep structure", () => {
	it.each([
		["script.sh", "Invoke-Outer()", "Invoke-Inner()", "printf"],
		["script.ps1", "function Invoke-Outer", "function Invoke-Inner", "Write-Output"],
		["module.PSM1", "function Invoke-Outer", "filter Invoke-Inner", "Write-Output"],
	])("%s 无 LSP 时按同一函数边界提供局部读取、大纲和搜索归组", async (file, outer, inner, command) => {
		await useConfig({ read_lines: 1 });
		await seed(file, ["# 🧪", `${outer} {`, `  ${inner} {`,
			`    ${command} 'needle A'`, `    ${command} 'needle B'`, "  }", "  Invoke-Inner", "}"].join("\r\n"));
		const { read, grep } = toolsFor(file);
		const partial = readDetails(await read("4"));
		expect(partial.segments[0]?.structure?.enclosing_symbol).toEqual({ name: "Invoke-Outer.Invoke-Inner", kind: "function", line: 3, end_line: 6 });
		const full = readDetails(await read());
		expect(full.segments[0]?.structure?.remaining_symbols).toEqual([{ name: "Invoke-Outer", kind: "function", line: 2, end_line: 8 }]);
		expect((await grep("needle")).regions).toMatchObject([{ symbol: "Invoke-Outer.Invoke-Inner", start_line: 3, end_line: 6, match_lines: [4, 5], declaration: inner }]);
	});

	it("LSP 保留外层范围，两种工具补全声明、内层函数和匿名回调", async () => {
		const tools = await setup();
		const read = readDetails(await tools.read("6,9"));
		expect(read.segments[0]?.structure?.enclosing_symbol).toEqual({ name: "outer.inner", kind: "function", line: 5, end_line: 7 });
		expect(read.segments[1]?.structure?.enclosing_symbol).toEqual({ name: "outer", kind: "function", line: 1, end_line: 11 });
		const inner = await tools.grep("work");
		expect(inner.regions).toMatchObject([{ start_line: 5, end_line: 7, symbol: "outer.inner" }]);
		const anonymous = await tools.grep("inner\\(\\) \\+");
		expectAnonymousCallback(anonymous);
		expect(anonymous.regions[0]?.kind).toBe("function");
		expect(formatCompactGrepResult(anonymous)).toBe('<grep>\ncode.ts:8-10 in outer\n  return values.map((value) => {\n  9:     return inner() + value;\n</grep>');
		const result = await tools.grep("outer");
		expect(result.regions).toMatchObject([{ start_line: 1, end_line: 11, declaration: "function outer( values: string[], )" }]);
	});

	it("平面符号按位置补全同名函数，read 和 grep 都定位到各自的函数体", async () => {
		const uri = pathToFileURL(file("code.ts")).toString();
		const symbols = ([["audit", 6], ["api", 1]] as const).map(([containerName, line]) => ({
			name: "send", kind: 12, containerName, location: { uri, range: {
				start: { line, character: 18 }, end: { line, character: 22 },
			} },
		}));
		const tools = await setup({ routes: {
			"textDocument/documentSymbol": reply(symbols),
		} });
		await seed("code.ts", [
			"namespace api {", "  export function send() {", "    return post(request);", "  }", "}",
			"namespace audit {", "  export function send() {", "    return log(request);", "  }", "}",
		].join("\n"));
		const read = readDetails(await tools.read("3,8"));
		expect(read.segments.map(segment => segment.structure?.enclosing_symbol?.name)).toEqual(["api.send", "audit.send"]);
		const grep = await tools.grep("log\\(request");
		expect(grep.regions).toMatchObject([{ symbol: "audit.send", start_line: 7, end_line: 9, match_lines: [8] }]);
	});

	it("禁用 LSP 时 partial read 仍提供语法结构，完整 read 不启动分析服务", async () => {
		const tools = await setup({}, { enabled: false });
		const full = readDetails(await tools.read());
		expect(full.segments[0]?.structure).toBeUndefined();
		const partial = await tools.read("6");
		expect(readDetails(partial).segments[0]?.structure?.enclosing_symbol?.name).toBe("outer.inner");
		expect(partial.content).toEqual([expect.objectContaining({ text: expect.stringContaining('<structure enclosing="function outer.inner 5-7"/>') })]);
		expect(tools.server.connections).toBe(0);
	});

	it("LSP 的生成回调名不替代具名归属", async () => {
		const callbackRange = { start: { line: 7, character: 20 }, end: { line: 9, character: 3 } };
		const tools = await setup({ routes: {
			"textDocument/documentSymbol": reply([{
				...outer, children: [{ name: "values.map() callback", kind: 12, range: callbackRange, selectionRange: callbackRange }],
			}]),
		} });
		const read = await tools.read("9");
		expect(read.content).toEqual([{ type: "text", text: '<read path="code.ts" lines="9-9/11">\n    return inner() + value;\n<structure enclosing="function outer 1-11"/>\n</read>' }]);
		expectAnonymousCallback(await tools.grep("inner\\(\\) \\+"));
	});

	it.each([
		{ name: "嵌套回调", text: "function outer() {\n  return values.map((value) => {\n    return value.filter((entry) => {\n      return needle(entry);\n    });\n  });\n}", lines: "4", range: [3, 5], enclosing: "outer", structure: "function outer 1-7", header: "return value.filter((entry) => {" },
		{ name: "顶层路由回调", text: 'app.get(\n  "/users",\n  async (req, res) => {\n    return needle(req);\n  },\n);', lines: "4", range: [3, 5], header: 'app.get( "/users", async (req, res) => {' },
		{ name: "绑定箭头函数", text: "const transform = (value) => {\n  return needle(value);\n};", lines: "2", range: [1, 3], symbol: "transform", structure: "declaration transform 1-3" },
		{ name: "对象属性回调", text: "const handlers = {\n  onClick: () => {\n    return needle();\n  },\n};", lines: "3", range: [2, 4], symbol: "handlers.onClick", structure: "declaration handlers.onClick 2-4" },
	])("禁用 LSP 时 $name 保留定位与具名归属", async (sample) => {
		const tools = await setup({}, { enabled: false });
		await seed("code.ts", sample.text);
		const read = await tools.read(sample.lines);
		const rendered = read.content.map((item) => "text" in item ? item.text : "").join("\n");
		if (sample.structure === undefined) expect(rendered).not.toContain("<structure");
		else expect(rendered).toContain(`<structure enclosing="${sample.structure}"/>`);
		const grep = await tools.grep("needle");
		expect(grep.regions).toHaveLength(1);
		const region = grep.regions[0];
		expect(region).toMatchObject({ start_line: sample.range[0], end_line: sample.range[1] });
		expect(region?.symbol).toBe(sample.symbol);
		expect(region?.enclosing_symbol).toBe(sample.enclosing);
		if (sample.header !== undefined) {
			expect(region?.context).toBe(sample.header);
			expect(region?.declaration).toBeUndefined();
			expect(formatCompactGrepResult(grep)).toContain(`\n  ${sample.header}\n`);
		}
		expect(region?.match_lines).toEqual([Number(sample.lines)]);
		expect(tools.server.connections).toBe(0);
	});

	it("错误恢复区域不成为确定边界，解析状态只保留在 details", async () => {
		const tools = await setup({ capabilities: {} });
		await seed("code.ts", "function good() { return 1; }\nfunction broken( {\n  work();\n");
		const read = await tools.read("3");
		expect(readDetails(read).segments[0]?.structure?.parse_errors?.length).toBeGreaterThan(0);
		expect(read.content).toEqual([{ type: "text", text: '<read path="code.ts" lines="3-3/3">\n  work();\n</read>' }]);
		const grep = await tools.grep("work");
		expect(grep.regions[0]?.kind).toBe("text");
		expect(grep.structure_issues?.some((issue) => issue.kind === "parse")).toBe(true);
		expect(formatCompactGrepResult(grep).split("\n")[0]).toBe("<grep>");
	});

	it("局部读取报告同一函数其他行的零宽恢复错误，不影响相邻函数", async () => {
		const tools = await setup({}, { enabled: false });
		const code = "function broken() {\n  use(1;\n  return 42;\n}\nfunction good() {}";
		await seed("code.ts", code);
		const offset = code.indexOf(";");
		const read = readDetails(await tools.read("3,5"));
		expect(read.segments[0]?.structure?.parse_errors).toEqual([{ startLine: 2, endLine: 2, startByte: offset, endByte: offset }]);
		expect(read.segments[1]?.structure?.parse_errors).toBeUndefined();
	});

	it("范围冲突只在 details 保留双方证据，不悄悄覆盖 LSP", async () => {
		const tools = await setup({ routes: {
			"textDocument/documentSymbol": reply([{
				...outer, range: { start: outer.range.start, end: { line: 3, character: 3 } },
			}]),
		} });
		const result = await tools.read("3");
		const read = readDetails(result);
		expect(read.segments[0]?.structure?.conflicts?.length).toBeGreaterThan(0);
		expect(result.content).toEqual([{ type: "text", text: '<read path="code.ts" lines="3-3/11">\n  values: string[],\n<structure enclosing="function outer 1-4"/>\n</read>' }]);
		const grep = await tools.grep("values: string");
		expect(grep.structure_issues?.some((issue) => issue.kind === "range")).toBe(true);
		expect(formatCompactGrepResult(grep).split("\n")[0]).toBe("<grep>");
		const across = await tools.grep("function outer|return values");
		expect(across.regions).toHaveLength(2);
		expect(across.regions.flatMap((region) => region.match_lines ?? []).sort((a, b) => a - b)).toEqual([2, 8]);
	});

	it.each([0, 190])("导航不占行预算，字节预算重算后对应最终正文（注释宽度 %i）", async (padding) => {
		await useConfig({ read_lines: 8, read_bytes: 1024 });
		const tools = await setup({}, { enabled: false });
		const content = ["// 1", "// 2", "// 3", "// 4", "// 5", "function a() {}", "", "", "function b() {}", "", "", "function c() {}"]
			.map((line) => line.startsWith("//") ? line.padEnd(padding, ".") : line).join("\n");
		await seed("code.ts", content);
		const result = await tools.read();
		const read = readDetails(result);
		const segment = read.segments[0];
		if (segment === undefined) throw new Error("missing read segment");
		expect(segment.end_line).toBe(padding === 0 ? 8 : 4);
		expect(read.continuation).toEqual({ lines: `${segment.end_line + 1}-12` });
		expect(segment.structure?.remaining_symbols?.map((item) => item.line)).toEqual([6, 9, 12].filter((line) => line > segment.end_line));
		expect(result.content[0]).toMatchObject({ text: expect.stringContaining("<remaining_symbols>") });
	});

	it.each([0, 1])("大纲上限为 %i 时仅局部读取或需要大纲的截断读取启动 LSP", async limit => {
		const tools = await setup();
		expect(readDetails(await tools.read()).truncated).toBe(false);
		expect(tools.server.connections).toBe(0);
		await useConfig({ read_lines: 1, read_outline_symbols: limit });
		const truncated = readDetails(await tools.read());
		expect(truncated.truncated).toBe(true);
		if (!limit) expect(truncated.segments[0]?.structure).toBeUndefined();
		expect(tools.server.connections > 0).toBe(limit > 0);
		const partial = readDetails(await tools.read("6"));
		expect(partial.segments[0]?.structure?.enclosing_symbol?.name).toBe("outer.inner");
		expect(tools.server.connections).toBeGreaterThan(0);
	});

	it("LSP 文档分析失败时，语法大纲仍按 read 自身预算返回", async () => {
		await useConfig({ read_lines: 1, read_outline_symbols: 1 });
		await seed("code.ts", "// header\nfunction first() {}\nfunction second() {}\n");
		const runtime = open(lspOperations({ async documentAnalysis() { throw new Error("LSP unavailable"); } }));
		const result = await toolsFor("code.ts", runtime).read();
		expect(readDetails(result).segments[0]?.structure?.remaining_symbols).toEqual([
			{ name: "first", kind: "function", line: 2, end_line: 2 },
		]);
	});

	it("read 在语义请求期间取消时不返回半份正文或结构", async () => {
		const entered = Promise.withResolvers<void>();
		const tools = await setup({ routes: { "textDocument/documentSymbol": () => entered.resolve() } });
		const controller = new AbortController();
		const pending = tools.read("6", controller.signal);
		await entered.promise;
		controller.abort();
		const result = await pending;
		expect(result.isError).toBe(true);
		expect(result.details).toMatchObject({ status: "failed", error: { code: "OPERATION_ABORTED" } });
		await tools.server.cancelled;
	});
});
