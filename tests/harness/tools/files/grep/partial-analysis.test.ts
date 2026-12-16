import { writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";

import { formatCompactGrepResult } from "../../../../../src/harness/tools/files/grep/presenter.ts";
import { useTestConfigs } from "../../../../helpers/lifecycle.ts";
import { LocalFileTools } from "../../../../../src/harness/tools/files/workspace/local-tools.ts";
import { executeFile } from "../../../../helpers/file-invocation.ts";
import { createGrepTestContext, expectGrepSuccess } from "./fixtures.ts";
import { createManager, createProtocolServer, send, useTransportFixture } from "../../../workspace/lsp/transport/fixtures.ts";

const configFile = useTestConfigs();
const context = createGrepTestContext(configFile);
const transport = useTransportFixture(configFile);
const source = "export const Target = () => {\n  return true;\n};\n";
const symbol = {
	name: "Target", kind: 12,
	range: { start: { line: 0, character: 0 }, end: { line: 2, character: 2 } },
	selectionRange: { start: { line: 0, character: 13 }, end: { line: 0, character: 19 } },
};
const capabilities = {
	documentSymbolProvider: true, workspaceSymbolProvider: { resolveProvider: true },
	referencesProvider: true, callHierarchyProvider: true,
};

type ServerOptions = Parameters<typeof createProtocolServer>[1];

async function setup(options: ServerOptions = {}, timeoutSeconds = 0.5) {
	const server = await createProtocolServer(transport, {
		...options,
		capabilities: options.capabilities ?? capabilities,
		routes: {
			"textDocument/documentSymbol": (message, socket) => send(socket, { id: message.id, result: [symbol] }),
			"textDocument/prepareCallHierarchy": (message, socket) => send(socket, { id: message.id, result: null }),
			"textDocument/references": (message, socket) => send(socket, { id: message.id, result: [] }),
			"callHierarchy/outgoingCalls": (message, socket) => send(socket, { id: message.id, result: [] }),
			...options.routes,
		},
	});
	const manager = await createManager(transport, server, { request_timeout_seconds: timeoutSeconds });
	const host = new LocalFileTools(manager);
	onTestFinished(() => host.dispose());
	return {
		server,
		search: (query = "Target", signal?: AbortSignal) => executeFile(["grep", { query }], {
			host, cwd: context.workspace, sessionId: "search", ...(signal && { signal }),
		}),
	};
}

describe("grep partial LSP analysis", () => {
	it("混合语言中保留仅支持文档符号的 LSP 文件，无路由文件由 Tree-sitter 补充", async () => {
		await writeFile(path.join(context.workspace, "good.ts"), source);
		await writeFile(path.join(context.workspace, "other.py"), "def Target():\n    return True\n");
		const { search, server } = await setup({ capabilities: { documentSymbolProvider: true } });

		const result = expectGrepSuccess(await search());
		expect(result.regions).toEqual(expect.arrayContaining([
			expect.objectContaining({ path: "good.ts", kind: "function", relation_status: expect.objectContaining({ incomingCalls: "unsupported", outgoingCalls: "unsupported", references: "unsupported" }) }),
			expect.objectContaining({ path: "other.py", kind: "function" }),
		]));
		expect(result.stats.text_hits).toBe(2);
		expect(result.analysis).toEqual(expect.arrayContaining([
			{ path: "good.ts", symbols: "ok" }, { path: "other.py", symbols: "unsupported" },
		]));
		expect(server.methods).not.toContain("textDocument/prepareCallHierarchy");
		expect(server.methods).not.toContain("textDocument/references");
		expect(formatCompactGrepResult(result).split("\n")[0]).toBe("<grep>");
	});

	it.each(["error", "invalid-range", "invalid-children"] as const)("单文件文档符号 %s 时只补充该文件", async (mode) => {
		await writeFile(path.join(context.workspace, "good.ts"), source);
		await writeFile(path.join(context.workspace, "broken.ts"), source);
		const { search } = await setup({ routes: {
			"textDocument/documentSymbol": (message, socket) => {
				if (!JSON.stringify(message.params).includes("broken.ts")) {
					send(socket, { id: message.id, result: [symbol] });
				} else if (mode === "error") {
					send(socket, { id: message.id, error: { code: -32000, message: "document unavailable" } });
				} else if (mode === "invalid-children") {
					send(socket, { id: message.id, result: [{ ...symbol, children: [null] }] });
				} else if (mode === "invalid-range") {
					send(socket, { id: message.id, result: [{ ...symbol, range: {
						start: { line: 0, character: 0 }, end: { line: 99, character: 0 },
					} }] });
				}
			},
		} }, 0.15);

		const result = expectGrepSuccess(await search());
		expect(result.regions.find((region) => region.path === "good.ts")?.kind).toBe("function");
		expect(result.regions.find((region) => region.path === "broken.ts")?.kind).toBe("declaration");
		expect(result.analysis).toEqual(expect.arrayContaining([
			{ path: "good.ts", symbols: "ok" },
			{ path: "broken.ts", symbols: "unavailable" },
		]));
		expect(result.regions.flatMap((region) => region.match_lines ?? [])).toEqual([1, 1]);
	});

	it("调用层次返回错误后仍保留符号和引用导航", async () => {
		await writeFile(path.join(context.workspace, "target.ts"), source);
		await writeFile(path.join(context.workspace, "caller.ts"), "consume();\n");
		const caller = pathToFileURL(path.join(context.workspace, "caller.ts")).toString();
		const { search } = await setup({ routes: {
			"textDocument/prepareCallHierarchy": (message, socket) => send(socket, { id: message.id, error: { code: -32000, message: "call hierarchy failed" } }),
			"textDocument/references": (message, socket) => send(socket, { id: message.id, result: [{
				uri: caller, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } },
			}] }),
		} }, 0.15);

		const result = expectGrepSuccess(await search());
		expect(result.regions[0]).toMatchObject({
			path: "target.ts", kind: "function", roles: ["definition", "referenced"],
			relation_status: { incomingCalls: "unavailable", references: "ok" },
			navigation: [{ kind: "reference", path: "caller.ts", line: 1, column: 1 }],
		});
		expect(result.analysis).toEqual([{ path: "target.ts", symbols: "ok" }]);
	});

	it.each(["textDocument/documentSymbol", "textDocument/prepareCallHierarchy"] as const)("%s 耗尽总预算后放弃本次增强，正文命中仍保留", async (method) => {
		await writeFile(path.join(context.workspace, "good.ts"), source);
		await writeFile(path.join(context.workspace, "target.ts"), source);
		const { search, server } = await setup({ routes: {
			[method]: (message, socket) => {
				if (JSON.stringify(message.params).includes("target.ts")) return;
				send(socket, { id: message.id, result: method === "textDocument/documentSymbol" ? [symbol] : null });
			},
		} }, 0.15);

		const result = expectGrepSuccess(await search());
		expect(result.regions).toHaveLength(2);
		expect(result.regions.every((region) => region.kind === "declaration" && region.navigation === undefined)).toBe(true);
		expect(result.regions.flatMap((region) => region.match_lines ?? [])).toEqual([1, 1]);
		expect(result.analysis).toEqual(expect.arrayContaining([
			{ path: "good.ts", symbols: "unavailable" }, { path: "target.ts", symbols: "unavailable" },
		]));
		await server.cancelled;
		expect(server.methods).not.toContain("shutdown");
	});

	it("引用请求失败仍按调用关系排序并展示导航，调用被删后重新搜索不沿用旧关系", async () => {
		await writeFile(path.join(context.workspace, "target.ts"), source);
		await writeFile(path.join(context.workspace, "another.ts"), source);
		const callerFile = path.join(context.workspace, "caller.ts");
		await writeFile(callerFile, "invoke();\n");
		const caller = pathToFileURL(callerFile).toString();
		const target = pathToFileURL(path.join(context.workspace, "target.ts")).toString();
		const { search } = await setup({ routes: {
			"textDocument/prepareCallHierarchy": (message, socket) => send(socket, { id: message.id,
				result: JSON.stringify(message.params).includes(target) ? [{ ...symbol, uri: target }] : null }),
			"callHierarchy/incomingCalls": (message, socket) => send(socket, { id: message.id, result: [{
				from: { name: "caller", kind: 12, uri: caller,
					range: { start: { line: 0, character: 0 }, end: { line: 0, character: 8 } },
					selectionRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } } },
				fromRanges: [{ start: { line: 0, character: 0 }, end: { line: 0, character: 6 } }],
			}] }),
			"textDocument/references": (message, socket) => send(socket, { id: message.id, error: { code: -32000, message: "references failed" } }),
		} });

		const result = expectGrepSuccess(await search());
		expect(result.regions[0]).toMatchObject({
			kind: "function", roles: ["definition", "called"],
			relation_status: { incomingCalls: "ok", references: "unavailable" },
			navigation: [{ kind: "caller", path: "caller.ts", line: 1, column: 1 }],
		});
		expect(formatCompactGrepResult(result)).toContain("caller: caller.ts:1:1");
		expect(result.regions.map(region => region.path)).toEqual(["target.ts", "another.ts"]);
		await writeFile(callerFile, "");
		const updated = expectGrepSuccess(await search());
		expect(updated.regions.find(region => region.path === "target.ts")?.roles).toEqual(["definition", "defined"]);
	});

	it("文档符号成功返回 null 时补充语法结构，不误判为 LSP 失败", async () => {
		await writeFile(path.join(context.workspace, "target.ts"), source);
		const { search, server } = await setup({ routes: {
			"textDocument/documentSymbol": (message, socket) => send(socket, { id: message.id, result: null }),
		} });
		const result = expectGrepSuccess(await search());
		expect(result.regions[0]?.kind).toBe("declaration");
		expect(result.analysis).toEqual([{ path: "target.ts", symbols: "ok" }]);
		expect(server.methods).toContain("textDocument/references");
		expect(formatCompactGrepResult(result).split("\n")[0]).toBe("<grep>");
	});

	it("引用和调用成功返回空集合时保持成功状态", async () => {
		await writeFile(path.join(context.workspace, "target.ts"), source);
		const { search } = await setup();
		const result = expectGrepSuccess(await search());
		expect(result.regions[0]).toMatchObject({ kind: "function", relation_status: { incomingCalls: "ok", references: "ok" } });
		expect(formatCompactGrepResult(result).split("\n")[0]).toBe("<grep>");
	});

	it("零命中时单个 workspace symbol resolve 失败不丢弃其他相关符号", async () => {
		await writeFile(path.join(context.workspace, "good.ts"), source);
		await writeFile(path.join(context.workspace, "broken.ts"), source);
		const uri = (file: string) => pathToFileURL(path.join(context.workspace, file)).toString();
		const { search } = await setup({ routes: {
			"workspace/symbol": (message, socket) => send(socket, { id: message.id, result: [
				{ name: "Target", kind: 12, location: { uri: uri("broken.ts") } },
				{ name: "Target", kind: 12, location: { uri: uri("good.ts"), range: symbol.selectionRange } },
			] }),
			"workspaceSymbol/resolve": (message, socket) => send(socket, { id: message.id, error: { code: -32000, message: "resolve failed" } }),
		} });
		const result = expectGrepSuccess(await search("TargetAlias"));
		expect(result.regions).toEqual([expect.objectContaining({ path: "good.ts", kind: "function", query_match: "semantic" })]);
		expect(result.analysis).toEqual(expect.arrayContaining([
			{ path: "good.ts", symbols: "ok", workspaceSymbols: "ok" },
			{ path: "broken.ts", symbols: "unavailable", workspaceSymbols: "unavailable" },
		]));
	});

	it("零命中时同一符号合并工作区与词法证据，展示行按源码顺序排列", async () => {
		const file = path.join(context.workspace, "target.ts");
		await writeFile(file, "export const Target = () => {\n  const first = 1;\n  return second(third);\n};\n");
		const uri = pathToFileURL(file).toString();
		const { search } = await setup({ routes: {
			"workspace/symbol": (message, socket) => send(socket, { id: message.id, result: [
				{ name: "Target", kind: 12, location: { uri, range: symbol.selectionRange } },
			] }),
			"textDocument/documentSymbol": (message, socket) => send(socket, { id: message.id, result: [
				{ ...symbol, range: { ...symbol.range, end: { line: 3, character: 2 } } },
			] }),
		} });
		const result = expectGrepSuccess(await search("Target first second third"));
		expect(result.regions).toMatchObject([{
			symbol: "Target", matched_by: ["lexical", "related"], sources: ["text-lexical"],
			display_lines: [{ line: 2 }, { line: 3 }],
		}]);
	});

	it("工作区符号成功返回空集合时不启动 Tree-sitter 补充", async () => {
		await writeFile(path.join(context.workspace, "target.ts"), source);
		const { search, server } = await setup({ routes: {
			"workspace/symbol": (message, socket) => send(socket, { id: message.id, result: null }),
		} });
		const result = expectGrepSuccess(await search("TargetAlias"));
		expect(result.regions).toEqual([]);
		expect(result.stats.parsed_files).toBe(0);
		expect(result.analysis).toEqual([{ path: "target.ts", symbols: "ok", workspaceSymbols: "ok" }]);
		expect(server.methods).not.toContain("textDocument/documentSymbol");
	});

	it("同一文件部分候选超过预算时仍保留已分析的 LSP 符号", async () => {
		const names = ["Target1", "Target2", "Target3", "Target4"];
		const lines = names.map((name) => `export const ${name} = () => 1;`);
		await writeFile(path.join(context.workspace, "target.ts"), `${lines.join("\n")}\n`);
		const uri = pathToFileURL(path.join(context.workspace, "target.ts")).toString();
		const symbols = names.map((name, line) => ({
			name, kind: 12,
			range: { start: { line, character: 0 }, end: { line, character: lines[line]?.length ?? 0 } },
			selectionRange: { start: { line, character: 13 }, end: { line, character: 13 + name.length } },
		}));
		const { search } = await setup({ routes: {
			"workspace/symbol": (message, socket) => send(socket, { id: message.id, result: symbols.map((item) => ({
				name: item.name, kind: item.kind, location: { uri, range: item.selectionRange },
			})) }),
			"textDocument/documentSymbol": (message, socket) => send(socket, { id: message.id, result: symbols }),
		} });
		const result = expectGrepSuccess(await search("TargetAlias"));
		expect(result.regions.map((region) => region.symbol)).toEqual(names.slice(0, 3));
		expect(result.regions.every((region) => region.kind === "function")).toBe(true);
		expect(result.analysis).toEqual([{ path: "target.ts", symbols: "skipped", workspaceSymbols: "ok" }]);
		expect(formatCompactGrepResult(result).split("\n")[0]).toBe("<grep>");
	});

	it("用户在关系请求期间取消时不返回已完成的符号结果", async () => {
		await writeFile(path.join(context.workspace, "target.ts"), source);
		const controller = new AbortController();
		const { search } = await setup({ routes: {
			"textDocument/references": () => controller.abort(),
		} });
		await expect(search("Target", controller.signal)).resolves.toMatchObject({
			status: "failed", error: { code: "OPERATION_ABORTED" },
		});
	});
});
