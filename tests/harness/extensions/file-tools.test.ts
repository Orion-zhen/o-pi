import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { validateToolCall, type Tool } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { lspManager } from "../../../src/harness/lsp/index.ts";
import { registerExtension } from "../../helpers/extension.ts";
import { createProtocolServer, diagnostic, send, useTransportFixture, writeConfig } from "../lsp/transport/fixtures.ts";
import { executeTool, localFileTools, textResult } from "../file-tools/extension-fixture.ts";

const transport = useTransportFixture();

it.each([
	["write", { content: "text" }],
	["edit", { edits: [{ old: "a", new: "b" }] }],
] as const)("%s 在 Pi 参数校验时拒绝空路径", (name, params) => {
	const { registered } = registerExtension<Tool>(localFileTools);
	const call = { type: "toolCall" as const, id: "file", name, arguments: { ...params, path: "" } };
	expect(() => validateToolCall(registered, call)).toThrow(/path:/u);
});

it.each([false, true])("文件修改不受进度通知异常影响，并发和顺序诊断对应各自文件：%s", async (parallel) => {
	const { registered, handlers } = registerExtension(localFileTools);
	const cwd = transport.workspace;
	const ctx = { cwd, sessionManager: { getSessionId: () => "batch", getBranch: () => [], getLeafId: () => null, getEntry: () => undefined } };
	const diagnostics = (message: string) => ({
		status: "errors" as const, file_errors: 1, file_warnings: 0, baseline: "unknown" as const,
		items: [{ severity: "error" as const, line: 1, column: 1, message }],
	});
	vi.spyOn(lspManager, "afterMutation").mockImplementation(async (input) => diagnostics(basename(input.filePath)));
	vi.spyOn(lspManager, "afterMutationBatch").mockImplementation(async (inputs) => {
		for (const input of inputs) expect(await readFile(input.filePath, "utf8")).toBe("updated\n");
		return inputs.map((input) => diagnostics(basename(input.filePath)));
	});
	const calls = [{ id: "a", name: "write" }, { id: "b", name: "edit" }];
	const onUpdate = vi.fn((_update: unknown) => { throw new Error("进度通知失败"); });
	try {
		await writeFile(join(cwd, "b.ts"), "before\n");
		await executeTool(registered, "read", { path: "b.ts" }, ctx);
		await handlers.get("message_end")?.({ message: {
			role: "assistant", content: calls.map((call) => ({ type: "toolCall", ...call, arguments: {} })),
		} });
		const write = registered.find((tool) => tool.name === "write");
		const edit = registered.find((tool) => tool.name === "edit");
		if (!write || !edit) throw new Error("文件工具未注册");
		const runWrite = () => write.execute("a", { path: "a.ts", content: "updated\n" }, undefined, onUpdate, ctx);
		const runEdit = () => edit.execute("b", { path: "b.ts", edits: [{ old: "before", new: "updated" }] }, undefined, onUpdate, ctx);
		await handlers.get("tool_execution_start")?.({ toolCallId: "a" });
		const a = runWrite();
		if (!parallel) await a;
		await handlers.get("tool_execution_start")?.({ toolCallId: "b" });
		const results = await Promise.all([a, runEdit()]);
		expect(onUpdate.mock.calls.map(([update]) => update)).toEqual(expect.arrayContaining([
			expect.objectContaining({ details: expect.objectContaining({ status: "writing", diff: expect.any(String) }) }),
			expect.objectContaining({ details: expect.objectContaining({ status: "editing", diff: expect.any(String) }) }),
			expect.objectContaining({ details: expect.objectContaining({ status: "post-processing", diff: expect.any(String) }) }),
		]));
		for (const [index, result] of results.entries()) {
			const file = index === 0 ? "a.ts" : "b.ts";
			expect(result.details).toMatchObject({ path: file, lsp: { diagnostics: { items: [{ message: file }] } } });
			expect(await readFile(join(cwd, file), "utf8")).toBe("updated\n");
		}
	} finally { await handlers.get("session_shutdown")?.({}, ctx); }
});

it("同一批次多次写入同一文件时共享最终内容的诊断", async () => {
	const cwd = transport.workspace;
	const ctx = { cwd, sessionManager: SessionManager.inMemory(cwd) };
	const { registered, handlers } = registerExtension(localFileTools);
	let openedText: string | undefined;
	const server = await createProtocolServer(transport, {
		capabilities: { textDocumentSync: 1, diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false } },
		routes: {
			"textDocument/didOpen": message => { openedText = (message.params as { textDocument: { text: string } }).textDocument.text; },
			"textDocument/diagnostic": (message, socket) => send(socket, { id: message.id, result: { kind: "full", items: [diagnostic(openedText ?? "not opened", 0)] } }),
		},
	});
	await writeConfig(transport, { type: "tcp", host: "127.0.0.1", port: server.port });
	transport.manager = lspManager;
	try {
		const write = registered.find(tool => tool.name === "write");
		if (!write) throw new Error("未注册 write");
		const ids = ["one", "two"];
		const calls = [...ids, "blocked"];
		await handlers.get("message_end")?.({ message: { role: "assistant",
			content: calls.map(id => ({ type: "toolCall", id, name: "write", arguments: {} })) } });
		for (const toolCallId of calls) await handlers.get("tool_execution_start")?.({ toolCallId });
		await handlers.get("tool_execution_end")?.({ toolCallId: "blocked" });
		const results = await Promise.all(ids.map(id => write.execute(id, { path: "a.ts", content: id }, undefined, undefined, ctx)));
		const finalContent = await readFile(join(cwd, "a.ts"), "utf8");
		for (const result of results) expect(result.details).toMatchObject({ status: "written", lsp: { diagnostics: { items: [{ message: finalContent }] } } });
		expect(server.methods.filter(method => method === "textDocument/diagnostic")).toHaveLength(1);
	} finally { await handlers.get("session_shutdown")?.({}, ctx); }
});

it("重载后可以继续编辑此前读过的文件", async () => {
	const cwd = transport.workspace;
	const sessionManager = SessionManager.inMemory(cwd);
	const ctx = { cwd, sessionManager };
	const first = registerExtension(localFileTools, { appendEntry: sessionManager.appendCustomEntry.bind(sessionManager) });
	await writeFile(join(cwd, "note.txt"), "before");
	try {
		expect(textResult(await executeTool(first.registered, "read", { path: "note.txt" }, ctx))).toContain("before");
	} finally { await first.handlers.get("session_shutdown")?.({ reason: "reload" }, ctx); }
	const reloaded = registerExtension(localFileTools);
	try {
		await reloaded.handlers.get("session_start")?.({ reason: "reload" }, ctx);
		const edit = await executeTool(reloaded.registered, "edit", { path: "note.txt", edits: [{ old: "before", new: "after" }] }, ctx);
		expect(edit.details).toMatchObject({ status: "applied" });
		expect(await readFile(join(cwd, "note.txt"), "utf8")).toBe("after");
	} finally { await reloaded.handlers.get("session_shutdown")?.({}, ctx); }
});
