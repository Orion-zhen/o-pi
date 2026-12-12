import path from "node:path";
import { expect, it } from "vitest";
import { configuredManager, createManager, createProtocolServer, send, tcpServer, useTransportFixture } from "./fixtures.ts";

const transport = useTransportFixture();

it("重复读取复用符号，超过文档上限后重新查询", async ({ signal }) => {
	const fake = await createProtocolServer(transport, {
		capabilities: { documentSymbolProvider: true, textDocumentSync: 1 },
		routes: { "textDocument/documentSymbol": (message, socket) => send(socket, { id: message.id, result: [{
			name: "target", kind: 12, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 20 } },
			selectionRange: { start: { line: 0, character: 9 }, end: { line: 0, character: 15 } },
		}] }) },
	});
	const manager = await createManager(transport, fake, { max_open_documents: 1 });
	for (const file of ["a.ts", "a.ts", "b.ts", "a.ts"]) {
		const units = await manager.documentAnalysis({ signal, workspaceRoot: transport.workspace, filePath: path.join(transport.workspace, file), content: "function target() {}" });
		expect(units).toMatchObject([{ name: "target", path: file }]);
	}
	expect(fake.methods.filter(method => method === "textDocument/documentSymbol")).toHaveLength(3);
	expect((await manager.status(transport.workspace)).servers).toMatchObject([{ open_documents: 0 }]);
});

it("编辑 TSX 后按 UTF-16 增量同步，保存时发送服务器要求的正文", async () => {
	const fake = await createProtocolServer(transport, {
		capabilities: { textDocumentSync: { openClose: true, change: 2, save: { includeText: true } },
			diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } },
		routes: { "textDocument/diagnostic": (message, socket) => send(socket, { id: message.id, result: { kind: "full", items: [] } }) },
	});
	const manager = await configuredManager(transport, { servers: { ts: tcpServer(fake, { typescriptreact: "*.tsx" }) } });
	const file = { workspaceRoot: transport.workspace, filePath: path.join(transport.workspace, "a.tsx") };
	const previous = 'const label = "😀1";\r\n';
	const next = 'const label = "😀2";\r\n';
	expect(await manager.afterMutation({ ...file, created: true, content: previous })).toMatchObject({ status: "clean" });
	expect(await manager.afterMutation({ ...file, created: false, content: next })).toMatchObject({ status: "clean" });
	expect(fake.messages.find(m => m.method === "textDocument/didOpen")?.params).toMatchObject({ textDocument: { languageId: "typescriptreact", text: previous } });
	expect(fake.messages.find(m => m.method === "textDocument/didChange")?.params).toMatchObject({ contentChanges: [{
		range: { start: { line: 0, character: previous.indexOf("1") }, end: { line: 0, character: previous.indexOf("1") + 1 } }, text: "2",
	}] });
	expect(fake.messages.filter(m => m.method === "textDocument/didSave").at(-1)?.params).toMatchObject({ text: next });
});
