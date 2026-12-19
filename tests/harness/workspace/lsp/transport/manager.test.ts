import path from "node:path";
import { expect, it } from "vitest";
import { FileChangeType } from "vscode-languageserver-protocol";
import { pathToFileUri } from "../../../../../src/harness/workspace/lsp/protocol/uri.ts";
import { configuredManager, createManager, createFakeServer, createProtocolServer, prepareSymbolSearch, send, tcpServer, useTransportFixture } from "./fixtures.ts";

const transport = useTransportFixture();

it("并发读取共享同一工作区的连接，不同工作区独立，reload 全部关闭", async ({ signal }) => {
	const fake = await createProtocolServer(transport, {
		capabilities: { documentSymbolProvider: true },
		routes: { "textDocument/documentSymbol": (message, socket) => send(socket, { id: message.id, result: [{
			name: "outer", kind: 12,
			range: { start: { line: 0, character: 0 }, end: { line: 2, character: 1 } },
			selectionRange: { start: { line: 0, character: 9 }, end: { line: 0, character: 14 } },
		}] }) },
	});
	const manager = await createManager(transport, fake);
	const roots = [transport.workspace, transport.configDir, transport.workspace];
	const results = await Promise.all(roots.map(root => manager.documentAnalysis({
		signal, workspaceRoot: root, filePath: path.join(root, "a.ts"), content: "function outer() {\n  return 1;\n}\n",
	})));
	expect(results).toMatchObject(roots.map(() => [{ name: "outer", startLine: 1, endLine: 3 }]));
	expect(fake.connections).toBe(2);
	expect(fake.messages.find(m => m.method === "initialize")?.params).toMatchObject({ processId: null });
	await manager.reload();
	expect(fake.methods.filter(method => method === "shutdown")).toHaveLength(2);
	for (const root of roots) expect((await manager.status(root)).servers).toEqual([]);
});

it("写入项目配置只通知已启动且订阅此路径的服务器", async ({ signal }) => {
	const workspaceRoot = transport.workspace;
	const fake = await createProtocolServer(transport, { routes: {
		initialized: (_, socket) => {
			send(socket, { id: 81, method: "workspace/configuration", params: { items: [{ section: "typescript.preferences" }] } });
			send(socket, { id: 82, method: "client/registerCapability", params: { registrations: [{
				id: "project-config", method: "workspace/didChangeWatchedFiles",
				registerOptions: { watchers: [{ globPattern: "**/tsconfig.json", kind: 3 }] },
			}] } });
			send(socket, { id: 83, method: "workspace/applyEdit", params: { edit: {} } });
			send(socket, { id: 84, method: "client/registerCapability", params: { registrations: [{
				id: "outside", method: "workspace/didChangeWatchedFiles", registerOptions: { watchers: [{
					globPattern: { baseUri: pathToFileUri(transport.configDir), pattern: "**/*.json" },
				}] },
			}] } });
		},
	} });
	const preferences = { quoteStyle: "single" };
	const manager = await configuredManager(transport, { diagnostics: { enabled: false }, servers: {
		ts: { ...tcpServer(fake), settings: { typescript: { preferences } } },
	} });
	const filePath = path.join(workspaceRoot, "nested", "tsconfig.json");
	const write = { workspaceRoot, filePath, content: "{}", created: false };
	await manager.afterMutation(write);
	expect(fake.connections).toBe(0);
	await manager.prepareCodeAnalysis({ signal, root: workspaceRoot, paths: ["a.ts"] });
	await expect.poll(() => fake.messages).toEqual(expect.arrayContaining([
		expect.objectContaining({ id: 81, result: [preferences] }),
		expect.objectContaining({ id: 82, result: null }),
		expect.objectContaining({ id: 83, error: expect.objectContaining({ code: -32601 }) }),
		expect.objectContaining({ id: 84, error: expect.objectContaining({ code: -32602 }) }),
	]));
	await manager.afterMutationBatch([write, { ...write, filePath: path.join(workspaceRoot, "package.json") }]);
	await expect.poll(() => fake.messages.find(m => m.method === "workspace/didChangeWatchedFiles")?.params).toEqual({
		changes: [{ uri: pathToFileUri(filePath), type: FileChangeType.Changed }],
	});
});

it("初始化失败时搜索降级，状态显示服务器错误", async () => {
	const fake = await createFakeServer(transport, (message, socket) => {
		if (message.method === "initialize") send(socket, { id: message.id, error: { code: -32000, message: "initialize failed" } });
	});
	const manager = await createManager(transport, fake);
	const search = await prepareSymbolSearch(manager, transport.workspace);
	expect(await search()).toMatchObject({ status: "success", analysis: [{ symbols: "unavailable" }] });
	expect((await manager.status(transport.workspace)).servers).toMatchObject([{ status: "unavailable", last_error: expect.stringContaining("initialize failed") }]);
});
