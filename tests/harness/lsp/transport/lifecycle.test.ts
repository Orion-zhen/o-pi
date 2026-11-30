import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { LspManager } from "../../../../src/harness/lsp/manager/manager.ts";
import { pathToFileUri } from "../../../../src/harness/lsp/protocol/uri.ts";
import { deferred } from "../../../helpers/async.ts";
import { testDocument, createManager, createFakeServer, createProtocolServer, createWorkspaceSymbolServer, directClient, documentSymbol, queryManagerSymbols, send, useTransportFixture, writeConfig } from "./fixtures.ts";

const transport = useTransportFixture();

describe("lsp transport lifecycle", () => {
	it.each([
		["workspace request", false],
		["workspaceSymbol/resolve", true],
	] as const)("grep 取消正在进行的 %s 并发送 $/cancelRequest", async (_name, resolveSymbol) => {
		const workspace = transport.workspace;
		const uri = pathToFileUri(path.join(workspace, "src", "target.ts"));
		const requestStarted = deferred<void>();
		const fake = await createFakeServer(transport, (message, socket) => {
			if (message.method === "initialize") {
				send(socket, {
					id: message.id,
					result: { capabilities: {
						workspaceSymbolProvider: resolveSymbol ? { resolveProvider: true } : true,
						documentSymbolProvider: true,
						referencesProvider: true,
						callHierarchyProvider: true,
					} },
				});
			} else if (message.method === "workspace/symbol") {
				if (resolveSymbol) {
					send(socket, { id: message.id, result: [{ name: "target", kind: 12, location: { uri }, data: { id: 1 } }] });
				} else {
					requestStarted.resolve();
				}
			} else if (message.method === "workspaceSymbol/resolve") {
				requestStarted.resolve();
			}
		});
		await writeConfig(transport, { type: "tcp", host: "127.0.0.1", port: fake.port }, { request_timeout_ms: 1000 });
		const manager = transport.manager = new LspManager();
		const controller = new AbortController();
		const pending = queryManagerSymbols(manager, workspace, "target", controller.signal);
		await requestStarted.promise;
		controller.abort();
		await expect(pending).resolves.toEqual([]);
		await fake.cancelled;
	});
	it("调用方取消后不等待共享 initialize 完成", async () => {
		const workspace = transport.workspace;
		const initializeSeen = deferred<void>();
		let releaseInitialize: () => void = () => undefined;
		const fake = await createFakeServer(transport, (message, socket) => {
			if (message.method === "initialize") {
				initializeSeen.resolve();
				releaseInitialize = () => send(socket, {
					id: message.id,
					result: { capabilities: { workspaceSymbolProvider: true, documentSymbolProvider: true, referencesProvider: true, callHierarchyProvider: true } },
				});
			}
		});
		const manager = await createManager(transport, fake, { startup_timeout_ms: 1000, request_timeout_ms: 1000 });
		const controller = new AbortController();
		const pending = queryManagerSymbols(manager, workspace, "target", controller.signal);
		await initializeSeen.promise;

		let settled = false;
		void pending.then(() => {
			settled = true;
		});
		controller.abort();
		await new Promise<void>((resolve) => setImmediate(resolve));
		const settledAfterCancellation = settled;

		releaseInitialize();
		await expect(pending).resolves.toEqual([]);
		expect(settledAfterCancellation).toBe(true);
	});
	it("预热和符号查询共享一次启动，TCP initialize 使用 null processId", async () => {
		let releaseInitialize: () => void = () => undefined;
		const initializeSeen = deferred<void>();
		const fake = await createFakeServer(transport, (message, socket) => {
			if (message.method === "initialize") {
				initializeSeen.resolve();
				releaseInitialize = () => send(socket, { id: message.id, result: { capabilities: {} } });
			}
		});
		const client = directClient(transport, fake);
		const starting = client.prewarm();
		const query = client.workspaceSymbols("target");
		await initializeSeen.promise;
		expect(fake.connections).toBe(1);
		expect(fake.methods.filter((method) => method === "initialize")).toHaveLength(1);
		releaseInitialize();
		await starting;
		await expect(query).resolves.toMatchObject({ status: "unsupported" });
		expect(fake.messages.find((message) => message.method === "initialize")).toMatchObject({
			params: { processId: null },
		});
	});
	it("停止旧连接时排队文档操作不会访问新连接或复用旧缓存", async () => {
		const firstSeen = deferred<void>();
		let requests = 0;
		const fake = await createProtocolServer(transport, {
			capabilities: { documentSymbolProvider: true, textDocumentSync: { openClose: true, change: 1 } },
			routes: { "textDocument/documentSymbol": (message, socket) => {
				requests += 1;
				if (requests === 1) firstSeen.resolve();
				else send(socket, { id: message.id, result: [documentSymbol("fresh", 0)] });
			} },
		});
		const client = directClient(transport, fake);
		const file = path.join(transport.workspace, "a.ts");
		const first = client.documentSymbols(testDocument(file, "old\n"));
		const queued = client.documentSymbols(testDocument(file, "queued\n"));
		await firstSeen.promise;
		const stopped = client.shutdown();
		const fresh = client.documentSymbols(testDocument(file, "fresh\n"));
		await expect(Promise.all([first, queued])).resolves.toEqual([{ status: "unavailable" }, { status: "unavailable" }]);
		await stopped;
		await expect(fresh).resolves.toEqual({ status: "ok", value: [documentSymbol("fresh", 0)] });
		expect(fake.connections).toBe(2);
		expect(requests).toBe(2);
		expect(fake.messages.filter((message) => message.method === "textDocument/didOpen")).toMatchObject([
			{ params: { textDocument: { version: 1, text: "old\n" } } },
			{ params: { textDocument: { version: 1, text: "fresh\n" } } },
		]);
		expect(client.status()).toMatchObject({ status: "ready", open_documents: 0 });
		expect(client.status().last_error).toBeUndefined();
	});

	it("idle timer 不会中断活动请求", async () => {
		let releaseRequest: () => void = () => undefined;
		const requestSeen = deferred<void>();
		const fake = await createWorkspaceSymbolServer(transport, (message, socket) => {
				requestSeen.resolve();
				releaseRequest = () => send(socket, { id: message.id, result: [] });
		});
		const client = directClient(transport, fake, 64, 10);
		await client.prewarm();
		// 只推进空闲超时，让真实 socket 的异步消息解码继续运行。
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const pending = client.workspaceSymbols("target");
			await vi.advanceTimersByTimeAsync(0);
			await requestSeen.promise;
			await vi.advanceTimersByTimeAsync(20);
			expect(client.status().status).toBe("ready");
			expect(fake.methods).not.toContain("shutdown");
			releaseRequest();
			vi.useRealTimers();
			await expect(pending).resolves.toEqual({ status: "ok", value: [] });
		} finally {
			vi.useRealTimers();
		}
	});
	it("reload 等待活动请求，并阻止新操作进入旧 client", async () => {
		const workspace = transport.workspace;
		let symbolRequests = 0;
		let releaseFirst: () => void = () => undefined;
		const firstSeen = deferred<void>();
		const fake = await createWorkspaceSymbolServer(transport, (message, socket) => {
				symbolRequests += 1;
				if (symbolRequests === 1) {
					firstSeen.resolve();
					releaseFirst = () => send(socket, { id: message.id, result: [] });
				} else {
					send(socket, { id: message.id, result: [] });
				}
		});
		const manager = await createManager(transport, fake);
		const first = queryManagerSymbols(manager, workspace, "first");
		await firstSeen.promise;
		const reloading = manager.reload();
		const second = queryManagerSymbols(manager, workspace, "second");
		expect(fake.methods).not.toContain("shutdown");
		releaseFirst();
		await expect(first).resolves.toEqual([]);
		await reloading;
		await expect(second).resolves.toEqual([]);
		expect(fake.connections).toBe(2);
		expect(fake.methods.filter((method) => method === "initialize")).toHaveLength(2);
	});
	it("一批写入的文件通知和诊断使用 reload 前的同一份配置", async () => {
		const fake = await createProtocolServer(transport, {
			capabilities: { diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false } },
			routes: { "textDocument/diagnostic": (message, socket) => send(socket, { id: message.id, result: { kind: "full", items: [] } }) },
		});
		const manager = await createManager(transport, fake, { enabled: false });
		const root = transport.workspace;
		expect((await manager.status(root)).enabled).toBe(false);
		await writeConfig(transport, { type: "tcp", host: "127.0.0.1", port: fake.port });
		const write = { workspaceRoot: root, filePath: path.join(root, "a.ts"), content: "", created: false };
		const saving = manager.afterMutation(write);
		const reload = manager.reload();
		expect(await saving).toBeUndefined();
		await reload;
		expect(await manager.afterMutation(write)).toMatchObject({ status: "clean" });
	});

	it("operation 与连续 reload 同 tick 时先登记活动操作", async () => {
		const workspace = transport.workspace;
		let symbolRequests = 0;
		let releaseRaced: () => void = () => undefined;
		const racedSeen = deferred<void>();
		const fake = await createWorkspaceSymbolServer(transport, (message, socket) => {
				symbolRequests += 1;
				if (symbolRequests === 2) {
					racedSeen.resolve();
					releaseRaced = () => send(socket, { id: message.id, result: [] });
				} else {
					send(socket, { id: message.id, result: [] });
				}
		});
		const manager = await createManager(transport, fake);
		await expect(queryManagerSymbols(manager, workspace, "warmup")).resolves.toEqual([]);

		const raced = queryManagerSymbols(manager, workspace, "raced");
		const firstReload = manager.reload();
		const secondReload = manager.reload();
		await racedSeen.promise;
		expect(fake.methods).not.toContain("shutdown");
		releaseRaced();
		await expect(raced).resolves.toEqual([]);
		await Promise.all([firstReload, secondReload]);
		expect(fake.methods.filter((method) => method === "shutdown")).toHaveLength(1);

		await expect(queryManagerSymbols(manager, workspace, "fresh")).resolves.toEqual([]);
		expect(fake.connections).toBe(2);
	});
	it("活动操作取消后释放 reload drain", async () => {
		const workspace = transport.workspace;
		let symbolRequests = 0;
		const pendingSeen = deferred<void>();
		const fake = await createWorkspaceSymbolServer(transport, (message, socket) => {
				symbolRequests += 1;
				if (symbolRequests === 1) send(socket, { id: message.id, result: [] });
				else pendingSeen.resolve();
		});
		const manager = await createManager(transport, fake);
		await expect(queryManagerSymbols(manager, workspace, "warmup")).resolves.toEqual([]);
		const controller = new AbortController();
		const pending = queryManagerSymbols(manager, workspace, "cancelled", controller.signal);
		await pendingSeen.promise;
		const reloading = manager.reload();
		expect(fake.methods).not.toContain("shutdown");
		controller.abort();

		await expect(pending).resolves.toEqual([]);
		await reloading;
		expect(fake.methods).toContain("$/cancelRequest");
		expect(fake.methods).toContain("shutdown");
	});
	it("crash 后保持 crashed，后续增强降级，reload 后按需创建新连接", async () => {
		const workspace = transport.workspace;
		let symbolRequests = 0;
		const uri = pathToFileUri(path.join(workspace, "src", "target.ts"));
		const fake = await createWorkspaceSymbolServer(transport, (message, socket) => {
				symbolRequests += 1;
				if (symbolRequests === 1) socket.destroy();
				else send(socket, { id: message.id, result: [{ name: "target", kind: 12, location: {
					uri,
					range: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } },
				} }] });
		});
		const manager = await createManager(transport, fake);

		await expect(queryManagerSymbols(manager, workspace, "target")).resolves.toEqual([]);
		await expect(manager.status(workspace)).resolves.toMatchObject({
			servers: [{ status: "crashed", open_documents: 0, last_error: expect.any(String) }],
		});
		await expect(queryManagerSymbols(manager, workspace, "after-crash")).resolves.toEqual([]);
		expect(fake.connections).toBe(1);

		await manager.reload();
		await expect(queryManagerSymbols(manager, workspace, "target")).resolves.toEqual([
			expect.objectContaining({ path: "src/target.ts", name: "target" }),
		]);
		expect(fake.connections).toBe(2);
		await expect(manager.status(workspace)).resolves.toMatchObject({ servers: [{ status: "ready" }] });
	});
});
