import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { pathToFileUri } from "../../../../../src/harness/workspace/lsp/protocol/uri.ts";
import { createManager, createFakeServer, createProtocolServer, createWorkspaceSymbolServer, prepareSymbolSearch, send, useTransportFixture } from "./fixtures.ts";

const transport = useTransportFixture();
const targetSymbol = () => ({ name: "target", kind: 12, location: {
	uri: pathToFileUri(path.join(transport.workspace, "target.ts")),
	range: { start: { line: 0, character: 9 }, end: { line: 0, character: 15 } },
} });

describe("LSP 查询与连接生命周期", () => {
	it("取消 grep 不阻塞 reload，下一次搜索使用新连接", async () => {
		const entered = Promise.withResolvers<void>();
		const fake = await createProtocolServer(transport, {
			capabilities: { workspaceSymbolProvider: { resolveProvider: true } },
			routes: {
				"workspace/symbol": (message, socket) => {
					const { name, kind, location: { uri } } = targetSymbol();
					send(socket, { id: message.id, result: [{ name, kind, location: { uri } }] });
				},
				"workspaceSymbol/resolve": (message, socket) => {
					if (fake.connections === 1) entered.resolve();
					else send(socket, { id: message.id, result: targetSymbol() });
				},
			},
		});
		const manager = await createManager(transport, fake);
		const search = await prepareSymbolSearch(manager, transport.workspace);
		const controller = new AbortController();
		const pending = search(controller.signal);
		await entered.promise;
		const reload = manager.reload();
		const next = search();
		controller.abort();
		expect(await pending).toMatchObject({ status: "failed", error: { code: "OPERATION_ABORTED" } });
		await fake.cancelled;
		await reload;
		expect(await next).toMatchObject({ stats: { text_hits: 0 }, regions: [{ symbol: "target" }] });
		expect(fake.connections).toBe(2);
	});

	it("取消 grep 不等待或中断共享的服务器预热", async () => {
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const fake = await createFakeServer(transport, async (message, socket) => {
			if (message.method === "initialize") {
				entered.resolve();
				await release.promise;
				send(socket, { id: message.id, result: { capabilities: {} } });
			}
		});
		const manager = await createManager(transport, fake);
		const search = await prepareSymbolSearch(manager, transport.workspace);
		const controller = new AbortController();
		const query = search(controller.signal);
		await entered.promise;
		controller.abort();
		try { expect(await query).toMatchObject({ status: "failed", error: { code: "OPERATION_ABORTED" } }); }
		finally { release.resolve(); }
		expect(await search()).toMatchObject({ status: "success" });
		expect((await manager.status(transport.workspace)).servers).toMatchObject([{ status: "ready" }]);
		expect(fake.connections).toBe(1);
	});

	it("长查询不被空闲回收，空闲关闭后搜索可重新启动服务", async () => {
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const fake = await createWorkspaceSymbolServer(transport, async (message, socket) => {
			entered.resolve();
			await release.promise;
			send(socket, { id: message.id, result: [targetSymbol()] });
		});
		const manager = await createManager(transport, fake, { idle_timeout_seconds: 1, request_timeout_seconds: 5 });
		const search = await prepareSymbolSearch(manager, transport.workspace);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const first = search();
			await entered.promise;
			await vi.advanceTimersByTimeAsync(1100);
			release.resolve();
			expect(await first).toMatchObject({ regions: [{ symbol: "target" }] });
			await vi.advanceTimersByTimeAsync(1100);
			expect((await manager.status(transport.workspace)).servers).toMatchObject([{ status: "stopped" }]);
		} finally { release.resolve(); vi.useRealTimers(); }
		expect(await search()).toMatchObject({ regions: [{ symbol: "target" }] });
		expect(fake.connections).toBe(2);
	});

	it("服务器断开后搜索降级，reload 后可重新查到符号", async () => {
		const workspace = transport.workspace;
		const fake = await createWorkspaceSymbolServer(transport, (message, socket) => {
			if (fake.connections === 1) socket.destroy();
			else send(socket, { id: message.id, result: [targetSymbol()] });
		});
		const manager = await createManager(transport, fake);
		const search = await prepareSymbolSearch(manager, workspace);
		expect(await search()).toMatchObject({ status: "success", analysis: [{ symbols: "unavailable" }] });
		expect((await manager.status(workspace)).servers).toMatchObject([{ status: "crashed", last_error: expect.any(String) }]);
		expect(await search()).toMatchObject({ status: "success", analysis: [{ symbols: "unavailable" }] });
		expect(fake.connections).toBe(1);
		await manager.reload();
		expect(await search()).toMatchObject({ regions: [{ path: "target.ts", symbol: "target" }], analysis: [{ workspaceSymbols: "ok" }] });
		expect(fake.connections).toBe(2);
	});
});
