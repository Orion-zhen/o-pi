import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { validateToolCall, type Tool } from "@earendil-works/pi-ai";
import { createTestSession } from "../../../helpers/session-manager.ts";
import { expect, it, vi } from "vitest";
import { lspManager } from "../../../../src/harness/workspace/lsp/index.ts";
import { createProtocolServer, diagnostic, send, tcpServer, useTransportFixture, writeConfig } from "../../workspace/lsp/transport/fixtures.ts";
import { localFileTools, openFileTools, progressUpdate, textResult } from "./fixture.ts";

const transport = useTransportFixture();

it.each([
	["write", { content: "text" }],
	["edit", { edits: [{ old: "a", new: "b" }] }],
] as const)("%s 在 Pi 参数校验时拒绝空路径", (name, params) => {
	const { registered } = localFileTools<Tool>();
	const call = { type: "toolCall" as const, id: "file", name, arguments: { ...params, path: "" } };
	expect(() => validateToolCall(registered, call)).toThrow(/path:/u);
});

it.each([false, true])("文件修改不受进度通知异常影响，并发和顺序诊断对应各自文件：%s", async (parallel) => {
	const cwd = transport.workspace;
	const { files, run, close } = openFileTools(cwd);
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
		await run("read", { path: "b.ts" });
		if (parallel) await files.captureGroup(calls);
		const a = run("write", { path: "a.ts", content: "updated\n" }, { id: "a", onUpdate });
		if (!parallel) await a;
		const b = run("edit", { path: "b.ts", edits: [{ old: "before", new: "updated" }] }, { id: "b", onUpdate });
		const results = await Promise.all([a, b]);
		const statuses = ["writing", "editing", "post-processing"] as const;
		expect(onUpdate.mock.calls.map(([update]) => update)).toEqual(expect.arrayContaining(
			statuses.map(status => progressUpdate({ status, diff: expect.any(String) })),
		));
		for (const [index, result] of results.entries()) {
			const file = index === 0 ? "a.ts" : "b.ts";
			expect(result.details).toMatchObject({ path: file, lsp: { diagnostics: { items: [{ message: file }] } } });
			expect(await readFile(join(cwd, file), "utf8")).toBe("updated\n");
		}
	} finally { await close(); }
});

it("成功和失败的修改在执行结束时都离开批次，复用调用 ID 不沿用旧诊断", async () => {
	const { files, run, close } = openFileTools(transport.workspace);
	using single = vi.spyOn(lspManager, "afterMutation").mockResolvedValue(undefined);
	using batch = vi.spyOn(lspManager, "afterMutationBatch").mockResolvedValue([undefined]);
	try {
		await files.captureGroup([{ id: "a", name: "write" }, { id: "b", name: "edit" }]);
		const results = await Promise.all([
			run("write", { path: "a.txt", content: "first" }, { id: "a" }),
			run("edit", { path: "missing.txt", edits: [{ old: "a", new: "b" }] }, { id: "b" }),
		]);
		expect(results).toMatchObject([{ details: { status: "written" } }, { details: { error: { code: "FILE_NOT_FOUND" } } }]);
		expect(batch).toHaveBeenCalledOnce();
		for (const id of ["a", "b"]) await run("write", { path: `${id}.txt`, content: "next" }, { id });
		expect(single).toHaveBeenCalledTimes(2);
	} finally { await close(); }
});

it("同一批次多次写入同一文件时共享最终内容的诊断", async () => {
	const cwd = transport.workspace;
	const { files, run, close } = openFileTools(cwd);
	let openedText: string | undefined;
	const server = await createProtocolServer(transport, {
		capabilities: { textDocumentSync: 1, diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false } },
		routes: {
			"textDocument/didOpen": message => { openedText = (message.params as { textDocument: { text: string } }).textDocument.text; },
			"textDocument/diagnostic": (message, socket) => send(socket, { id: message.id, result: { kind: "full", items: [diagnostic(openedText ?? "not opened", 0)] } }),
		},
	});
	await writeConfig(transport, { servers: { tcp: tcpServer(server) } });
	transport.manager = lspManager;
	try {
		const ids = ["one", "two"];
		const calls = [...ids, "blocked"];
		await files.captureGroup(calls.map(id => ({ id, name: "write" })));
		await files.toolEnd({ type: "tool_execution_end", toolName: "write", toolCallId: "blocked", result: { content: [] }, isError: true });
		const results = await Promise.all(ids.map(id => run("write", { path: "a.ts", content: id }, { id })));
		const finalContent = await readFile(join(cwd, "a.ts"), "utf8");
		for (const result of results) expect(result.details).toMatchObject({ status: "written", lsp: { diagnostics: { items: [{ message: finalContent }] } } });
		expect(server.methods.filter(method => method === "textDocument/diagnostic")).toHaveLength(1);
	} finally { await close(); }
});

it("连续重载只保存有变化的文件观测，恢复后仍能继续编辑", async () => {
	const cwd = transport.workspace;
	const sessionManager = createTestSession(cwd);
	const path = "note.txt";
	const first = openFileTools(cwd, sessionManager);
	try {
		await writeFile(join(cwd, path), "before");
		expect(textResult(await first.run("read", { path }))).toContain("before");
	} finally { await first.close(); }
	const saved = sessionManager.getLeafId();
	const unchanged = openFileTools(cwd, sessionManager);
	try {
		await unchanged.restore();
		await unchanged.run("read", { path });
	} finally { await unchanged.close(); }
	expect(sessionManager.getLeafId()).toBe(saved);

	const reloaded = openFileTools(cwd, sessionManager);
	try {
		await reloaded.restore();
		const edit = await reloaded.run("edit", { path, edits: [{ old: "before", new: "after" }] });
		expect(edit.details).toMatchObject({ status: "applied" });
		expect(await readFile(join(cwd, path), "utf8")).toBe("after");
	} finally { await reloaded.close(); }
	expect(sessionManager.getLeafId()).not.toBe(saved);
});
