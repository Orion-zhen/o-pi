import path from "node:path";
import { describe, expect, it } from "vitest";
import { pathToFileUri } from "../../../../../src/harness/workspace/lsp/protocol/uri.ts";
import { deferred } from "../../../../helpers/async.ts";
import { createManager, createProtocolServer, diagnostic, send, useTransportFixture } from "./fixtures.ts";

const transport = useTransportFixture();

describe("lsp transport diagnostics", () => {
	it("写入接受无版本的发布诊断，编辑后迟到的旧版本不能充当新诊断", async () => {
		const workspaceRoot = transport.workspace;
		const filePath = path.join(workspaceRoot, "a.ts");
		const uri = pathToFileUri(filePath);
		const fake = await createProtocolServer(transport, {
			capabilities: { textDocumentSync: 1 },
			routes: {
				"textDocument/didOpen": (_, socket) => send(socket, { method: "textDocument/publishDiagnostics", params: { uri, diagnostics: [diagnostic("missing Foo", 0)] } }),
				"textDocument/didChange": (_, socket) => send(socket, { method: "textDocument/publishDiagnostics", params: { uri, version: 1, diagnostics: [diagnostic("missing Foo", 0)] } }),
			},
		});
		const manager = await createManager(transport, fake, { diagnostics: { max_wait_seconds: 0.15, settle_seconds: 0 } });
		const write = { workspaceRoot, filePath, content: "Foo();", created: true };
		expect(await manager.afterMutation(write)).toMatchObject({ status: "errors", items: [{ message: "missing Foo" }] });
		expect(await manager.afterMutation({ ...write, created: false, content: "" })).toMatchObject({ status: "timeout", items: [] });
	});

	it("同一 URI 排队保存时，排队期间收到的旧诊断不属于新正文", async ({ signal }) => {
		const workspaceRoot = transport.workspace;
		const filePath = path.join(workspaceRoot, "queued.ts");
		const uri = pathToFileUri(filePath);
		const reading = deferred<void>();
		const release = deferred<void>();
		const fake = await createProtocolServer(transport, {
			capabilities: { textDocumentSync: 1, documentSymbolProvider: true },
			routes: { "textDocument/documentSymbol": async (message, socket) => {
				reading.resolve();
				await release.promise;
				send(socket, { method: "textDocument/publishDiagnostics", params: { uri, version: 1, diagnostics: [diagnostic("old error", 0)] } });
				send(socket, { id: message.id, result: [] });
			} },
		});
		const manager = await createManager(transport, fake, { diagnostics: { max_wait_seconds: 0.1, settle_seconds: 0 } });
		const read = manager.documentAnalysis({ signal, workspaceRoot, filePath, content: "bad();" });
		await reading.promise;
		const save = manager.afterMutation({ workspaceRoot, filePath, content: "fixed();", created: false });
		await new Promise<void>(resolve => setImmediate(resolve));
		release.resolve();
		await read;
		expect(await save).toMatchObject({ status: "timeout", items: [] });
	});

	it("后续编辑用 previousResultId 拉取诊断，未变化报告沿用原有错误", async () => {
		const workspaceRoot = transport.workspace;
		const filePath = path.join(workspaceRoot, "a.ts");
		const relatedUri = pathToFileUri(path.join(workspaceRoot, "related.ts"));
		const fake = await createProtocolServer(transport, {
			capabilities: { diagnosticProvider: { identifier: "typescript", interFileDependencies: true, workspaceDiagnostics: false } },
			routes: { "textDocument/diagnostic": (message, socket) => {
				const unchanged = (message.params as { previousResultId?: string }).previousResultId === "r1";
				send(socket, { id: message.id, result: unchanged ? { kind: "unchanged", resultId: "r1" } : {
					kind: "full", resultId: "r1", items: [diagnostic("missing Foo", 0)], relatedDocuments: {
						[relatedUri]: { kind: "full", items: [diagnostic("related error", 0)] },
					},
				} });
			} },
		});
		const manager = await createManager(transport, fake);
		const write = { workspaceRoot, filePath, content: "Foo();", created: true };
		expect(await manager.afterMutation(write)).toMatchObject({ status: "errors", items: [{ message: "missing Foo" }] });
		const baseline = await manager.beforeMutation(write);
		expect(await manager.afterMutation({ ...write, created: false, content: "Foo();\n", ...(baseline && { baseline }) })).toMatchObject({ items: [{ message: "missing Foo", change: "existing" }] });
		expect(await manager.knownDiagnostics(workspaceRoot, "related.ts")).toMatchObject([{ path: "related.ts", items: [{ message: "related error" }] }]);
		expect(fake.messages.filter(message => message.method === "textDocument/diagnostic").map(message => message.params)).toEqual([
			{ identifier: "typescript", textDocument: { uri: pathToFileUri(filePath) } },
			{ identifier: "typescript", textDocument: { uri: pathToFileUri(filePath) }, previousResultId: "r1" },
		]);
	});

	it("并行写入先同步全部文档，reload 等本批诊断返回后才关闭连接", async () => {
		const started = deferred<void>();
		const release = deferred<void>();
		let pulls = 0;
		const fake = await createProtocolServer(transport, {
			capabilities: { textDocumentSync: 1, diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false } },
			routes: { "textDocument/diagnostic": async (message, socket) => {
				if (++pulls === 4) started.resolve();
				await release.promise;
				const { uri } = (message.params as { textDocument: { uri: string } }).textDocument;
				send(socket, { id: message.id, result: { kind: "full", items: [diagnostic(path.basename(uri), 0)] } });
			} },
		});
		const manager = await createManager(transport, fake);
		const names = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"];
		const batch = manager.afterMutationBatch(names.map(name => ({
			workspaceRoot: transport.workspace, filePath: path.join(transport.workspace, name), content: "test();", created: true,
		})));
		await started.promise;
		const reload = manager.reload();
		try {
			expect(fake.methods.filter(method => method.startsWith("textDocument/"))).toEqual([
				...names.map(() => "textDocument/didOpen"), ...Array(4).fill("textDocument/diagnostic"),
			]);
		} finally { release.resolve(); }
		expect((await batch).map(summary => summary?.items[0]?.message)).toEqual(names);
		await reload;
		expect((await manager.status(transport.workspace)).servers).toEqual([]);
	});
});
