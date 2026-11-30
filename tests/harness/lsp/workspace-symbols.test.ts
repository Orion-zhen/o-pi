import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LocalFileTools } from "../../../src/harness/file-tools/pi/local-tools.ts";
import { isGrepSuccess } from "../../../src/harness/file-tools/pi/guards.ts";
import { invokeFile } from "../../helpers/file-invocation.ts";
import { deferred } from "../../helpers/async.ts";
import { LspManager } from "../../../src/harness/lsp/manager/manager.ts";
import { pathToFileUri } from "../../../src/harness/lsp/protocol/uri.ts";
import { createProtocolServer, createWorkspaceSymbolServer, send, useTransportFixture } from "./transport/fixtures.ts";

const transport = useTransportFixture();
const uri = (file: string) => pathToFileUri(path.join(transport.workspace, file));
const symbol = (file: string, name: string, start = 9) => ({ name, kind: 12, location: { uri: uri(file), range: {
	start: { line: 0, character: start }, end: { line: 0, character: start + name.length },
} } });
const route = (server: { port: number }, selector = "*.ts") => ({ tcp: { host: "127.0.0.1", port: server.port }, languages: { code: selector } });

async function managerWith(servers: Record<string, unknown>, config: Record<string, unknown> = {}) {
	const file = path.join(transport.configDir, "lsp.jsonc");
	await writeFile(file, JSON.stringify({ servers, ...config }));
	process.env.PI_LSP_CONFIG = file;
	return transport.manager = new LspManager();
}

async function search(manager: LspManager, query: string, files: Record<string, string>) {
	const cwd = transport.workspace;
	for (const [file, text] of Object.entries(files)) await writeFile(path.join(cwd, file), text);
	const host = new LocalFileTools(manager);
	try {
		const result = await invokeFile(["grep", { query, path: Object.keys(files) }], { cwd, host, sessionId: "search", pathAccess: { mounts: [], managedSchemes: [] } });
		if (!isGrepSuccess(result.details)) throw new Error(JSON.stringify(result.details));
		expect(result.details.stats.text_hits).toBe(0);
		return result.details.regions;
	} finally { host.dispose(); }
}

describe("工作区符号搜索", () => {
	it("排除的工作区不启动读、写或搜索增强", async () => {
		const fake = await createProtocolServer(transport, {});
		const root = transport.workspace;
		const manager = await managerWith({ ts: route(fake) }, { exclude_paths: [root] });
		const document = { workspaceRoot: root, filePath: path.join(root, "a.ts"), content: "const a = 1;" };
		expect(await manager.documentAnalysis(document)).toBeUndefined();
		expect(await manager.afterMutation({ ...document, created: true })).toBeUndefined();
		expect(await search(manager, "target", { "a.ts": document.content })).toEqual([]);
		expect(fake.connections).toBe(0);
	});

	it("启动程序缺失或文件路由歧义时，状态说明无法增强的原因", async () => {
		const missing = { command: ["definitely-missing-o-pi-lsp"], languages: { typescript: "*.ts" } };
		const files = { "a.ts": "function target() {}" };
		const manager = await managerWith({ ts: missing, js: missing });
		expect(await search(manager, "absent", files)).toEqual([]);
		expect(await manager.status(transport.workspace)).toMatchObject({ last_error: expect.stringContaining("matches multiple"), servers: [] });
		await writeFile(path.join(transport.configDir, "lsp.jsonc"), JSON.stringify({ servers: { ts: missing } }));
		await manager.reload();
		expect(await search(manager, "absent", files)).toEqual([]);
		expect(await manager.status(transport.workspace)).toMatchObject({ servers: [{ id: "ts", status: "unavailable" }] });
	});

	it("同名定义受配置上限约束", async () => {
		const paths = ["a.ts", "b.ts", "c.ts"];
		const fake = await createWorkspaceSymbolServer(transport, (message, socket) => send(socket, { id: message.id, result: paths.map(file => symbol(file, "Target")) }));
		const manager = await managerWith({ ts: route(fake) }, { grep: { max_exact_leaf_symbols: 2 } });
		const regions = await search(manager, "target", Object.fromEntries(paths.map(file => [file, "function Target() {}"])));
		expect(regions.filter(region => region.symbol === "Target").map(region => region.path)).toEqual(["a.ts", "b.ts"]);
		expect(regions.find(region => region.path === "c.ts")?.kind).toBe("text");
	});

	it("限定名查询选取匹配容器中的方法", async () => {
		const files = { "parser.ts": "class Parser { parse() {} }", "lexer.ts": "class Lexer { parse() {} }" };
		const fake = await createWorkspaceSymbolServer(transport, (message, socket) => send(socket, { id: message.id, result: [
			{ ...symbol("lexer.ts", "parse", 14), containerName: "Lexer" }, { ...symbol("parser.ts", "parse", 15), containerName: "Parser" },
		] }));
		const manager = await managerWith({ ts: route(fake) });
		expect(await search(manager, "Parser.parse", files)).toMatchObject([{ path: "parser.ts", symbol: "Parser.parse" }]);
	});

	it("专用和 fallback 服务器分别处理归属路径，忽略对方报告的候选", async () => {
		const files = { "special.ts": "function targetA() {}", "other.ts": "function targetB() {}" };
		const symbols = [symbol("special.ts", "targetA"), symbol("other.ts", "targetB")];
		const dedicated = await createWorkspaceSymbolServer(transport, (message, socket) => send(socket, { id: message.id, result: symbols }));
		const fallback = await createWorkspaceSymbolServer(transport, (message, socket) => send(socket, { id: message.id, result: symbols }));
		const manager = await managerWith({ dedicated: route(dedicated, "special.ts"), fallback: { ...route(fallback), fallback: true } });
		expect(await search(manager, "Target", { "special.ts": files["special.ts"] })).toMatchObject([{ symbol: "targetA" }]);
		expect(fallback.connections).toBe(0);
		expect((await search(manager, "Target", files)).map(region => region.symbol).sort()).toEqual(["targetA", "targetB"]);
	});

	it("一台服务器查询失败时仍保留并行取得的另一种语言的定义", async () => {
		const pythonRequested = deferred<void>();
		const ts = await createWorkspaceSymbolServer(transport, async (message, socket) => {
			await pythonRequested.promise;
			send(socket, { id: message.id, result: [symbol("a.ts", "getTarget")] });
		});
		const py = await createWorkspaceSymbolServer(transport, (message, socket) => {
			pythonRequested.resolve();
			send(socket, { id: message.id, error: { code: -32603, message: "index unavailable" } });
		});
		const manager = await managerWith({ ts: route(ts), py: route(py, "*.py") });
		expect(await search(manager, "gettarget", { "a.ts": "function getTarget() {}", "b.py": "def run(): pass" })).toMatchObject([{ path: "a.ts", symbol: "getTarget" }]);
	});

	it("只 resolve 搜索范围和预算内的候选", async () => {
		const files = { "a.ts": "function targetA() {}", "b.ts": "function targetB() {}" };
		const candidates = ["outside", "a", "b"].map(file => ({ name: `target${file.toUpperCase()}`, kind: 12, location: { uri: uri(`${file}.ts`) } }));
		const fake = await createProtocolServer(transport, {
			capabilities: { workspaceSymbolProvider: { resolveProvider: true } },
			routes: {
				"workspace/symbol": (message, socket) => send(socket, { id: message.id, result: candidates }),
				"workspaceSymbol/resolve": (message, socket) => send(socket, { id: message.id, result: symbol("a.ts", "targetA") }),
			},
		});
		const manager = await managerWith({ ts: route(fake) }, { grep: { max_symbols: 1 } });
		const regions = await search(manager, "Target", files);
		expect(regions.filter(region => region.symbol !== undefined)).toMatchObject([{ path: "a.ts", symbol: "targetA" }]);
		expect(fake.messages.filter(message => message.method === "workspaceSymbol/resolve").map(message => message.params)).toEqual([candidates[1]]);
	});
});
