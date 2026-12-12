import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { deferred } from "../../../../helpers/async.ts";
import { invokeFile } from "../../../../helpers/file-invocation.ts";
import { LocalFileTools } from "../../../../../src/harness/tools/files/workspace/local-tools.ts";
import { pathToFileUri } from "../../../../../src/harness/workspace/lsp/protocol/uri.ts";
import { createManager, createProtocolServer, diagnostic, send, useTransportFixture } from "./fixtures.ts";

const transport = useTransportFixture();
const capabilities = {
	diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false },
	textDocumentSync: { openClose: true, change: 1, save: true },
	codeActionProvider: true,
};

function quickfix(uri: string, title = 'Import Foo from "./foo.js"') {
	return {
		title, kind: "quickfix",
		edit: { changes: { [uri]: [{
			range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
			newText: 'import { Foo } from "./foo.js";\n',
		}] } },
	};
}

describe("lsp mutation enhancements", () => {
	it("唯一内联 quickfix 只返回提示，并原样传回诊断 data，不修改文件", async () => {
		const filePath = path.join(transport.workspace, "a.ts");
		const uri = pathToFileUri(filePath);
		const content = "Foo();\n";
		await writeFile(filePath, content);
		const original = { ...diagnostic("Cannot find name 'Foo'.", 0), data: { fixId: "missing-import" } };
		const fake = await createProtocolServer(transport, {
			capabilities,
			routes: {
				"textDocument/diagnostic": (message, socket) => send(socket, { id: message.id, result: { kind: "full", items: [original] } }),
				"textDocument/codeAction": (message, socket) => send(socket, { id: message.id, result: [quickfix(uri)] }),
			},
		});
		const manager = await createManager(transport, fake);
		const result = await manager.afterMutation({ workspaceRoot: transport.workspace, created: false, filePath, content });
		expect(result?.items[0]?.hint).toBe('Import Foo from "./foo.js"');
		expect(fake.messages.find((message) => message.method === "textDocument/codeAction")).toMatchObject({
			params: { textDocument: { uri }, context: { diagnostics: [original], only: ["quickfix"] } },
		});
		expect(fake.methods).not.toContain("workspace/executeCommand");
		expect(fake.methods).not.toContain("codeAction/resolve");
		expect(await readFile(filePath, "utf8")).toBe(content);
	});

	it("有多个候选修复时不替用户选择，错误仍可见", async () => {
		const filePath = path.join(transport.workspace, "a.ts");
		const uri = pathToFileUri(filePath);
		const actions = [quickfix(uri), quickfix(uri, 'Import Foo from "./other.js"')];
		const fake = await createProtocolServer(transport, {
			capabilities,
			routes: {
				"textDocument/diagnostic": (message, socket) => send(socket, { id: message.id, result: { kind: "full", items: [diagnostic("Cannot find name 'Foo'.", 0)] } }),
				"textDocument/codeAction": (message, socket) => send(socket, { id: message.id, result: actions }),
			},
		});
		const manager = await createManager(transport, fake);
		const result = await manager.afterMutation({ workspaceRoot: transport.workspace, created: false, filePath, content: "Foo();\n" });
		expect(result).toMatchObject({ status: "errors", items: [{ message: "Cannot find name 'Foo'." }] });
		expect(result?.items[0]).not.toHaveProperty("hint");
		expect(fake.methods).not.toContain("workspace/executeCommand");
	});

	it("需要执行服务器命令的修复不采用，不影响另一项可直接展示的提示", async () => {
		const filePath = path.join(transport.workspace, "a.ts");
		const fake = await createProtocolServer(transport, {
			capabilities,
			routes: {
				"textDocument/diagnostic": (m, s) => send(s, { id: m.id, result: { kind: "full", items: [diagnostic("first", 0), diagnostic("second", 1)] } }),
				"textDocument/codeAction": (m, s) => send(s, { id: m.id, result: (m.params as { range: { start: { line: number } } }).range.start.line === 0
					? [{ title: "Fix first", command: "apply-fix" }] : [quickfix(pathToFileUri(filePath), "Fix second")] }),
			},
		});
		const manager = await createManager(transport, fake);
		const result = await manager.afterMutation({ workspaceRoot: transport.workspace, created: true, filePath, content: "a();\nb();" });
		expect(result?.items).toMatchObject([{ message: "first" }, { message: "second", hint: "Fix second" }]);
		expect(result?.items[0]).not.toHaveProperty("hint");
		expect(fake.methods).not.toContain("workspace/executeCommand");
	});

	it("写入再编辑时沿用诊断基线：新错误排在原有错误前，不重复请求原有错误的修复提示", async () => {
		const file = path.join(transport.workspace, "a.ts");
		const fake = await createProtocolServer(transport, {
			capabilities,
			routes: {
				"textDocument/diagnostic": async (message, socket) => {
					const items = [diagnostic("missing Foo", 0)];
					if ((await readFile(file, "utf8")).includes("Bar();")) items.push(diagnostic("missing Bar", 1));
					send(socket, { id: message.id, result: { kind: "full", items } });
				},
				"textDocument/codeAction": (message, socket) => send(socket, { id: message.id, result: [] }),
			},
		});
		const host = new LocalFileTools(await createManager(transport, fake));
		const ctx = { host, cwd: transport.workspace, sessionId: "diagnostics", pathAccess: { mounts: [], managedSchemes: [] } };
		try {
			await expect(invokeFile(["write", { path: "a.ts", content: "Foo();\n" }], ctx)).resolves.toMatchObject({ details: { status: "written" } });
			const edited = await invokeFile(["edit", { path: "a.ts", edits: [{ old: "Foo();", new: "Foo();\nBar();" }] }], ctx);
			expect(edited.details).toMatchObject({ status: "applied", lsp: { diagnostics: { items: [
				{ message: "missing Bar", change: "new" }, { message: "missing Foo", change: "existing" },
			] } } });
			expect(fake.messages.filter(message => message.method === "textDocument/codeAction")).toMatchObject([
				{ params: { context: { diagnostics: [{ message: "missing Foo" }] } } },
				{ params: { context: { diagnostics: [{ message: "missing Bar" }] } } },
			]);
		} finally { host.dispose(); }
	});

	it("每个文件最多为三个可见错误请求提示，警告不占名额", async () => {
		const filePath = path.join(transport.workspace, "a.ts");
		const uri = pathToFileUri(filePath);
		const fake = await createProtocolServer(transport, {
			capabilities,
			routes: {
				"textDocument/diagnostic": (message, socket) => send(socket, { id: message.id, result: { kind: "full", items: [
					{ ...diagnostic("unused value", 0), severity: 2 },
					...Array.from({ length: 4 }, (_, line) => diagnostic(`missing value ${line}`, line + 1)),
				] } }),
				"textDocument/codeAction": (message, socket) => send(socket, { id: message.id, result: [quickfix(uri)] }),
			},
		});
		const manager = await createManager(transport, fake);
		const result = await manager.afterMutation({ workspaceRoot: transport.workspace, created: false, filePath, content: "let value = 1;\nFoo();\nBar();\nBaz();\nQux();\n" });
		expect(result?.items.filter((item) => item.hint !== undefined)).toHaveLength(3);
		expect(fake.methods.filter((method) => method === "textDocument/codeAction")).toHaveLength(3);
	});

	it("诊断用完总预算时保留错误，但不再请求修复提示", async () => {
		const filePath = path.join(transport.workspace, "a.ts");
		const clock = vi.spyOn(Date, "now").mockReturnValue(10_000);
		const fake = await createProtocolServer(transport, {
			capabilities,
			routes: {
				"textDocument/diagnostic": (message, socket) => {
					clock.mockReturnValue(10_100);
					send(socket, { id: message.id, result: { kind: "full", items: [diagnostic("missing Foo", 0)] } });
				},
				"textDocument/codeAction": (message, socket) => send(socket, { id: message.id, result: [quickfix(pathToFileUri(filePath))] }),
			},
		});
		const manager = await createManager(transport, fake, { diagnostics: { max_wait_seconds: 0.1 } });
		const result = await manager.afterMutation({ workspaceRoot: transport.workspace, created: true, filePath, content: "Foo();" });
		expect(result).toMatchObject({ status: "errors", items: [{ message: "missing Foo" }] });
		expect(fake.methods).not.toContain("textDocument/codeAction");
	});

	it("修复提示超时只取消提示请求，不改变已取得的诊断", async () => {
		const filePath = path.join(transport.workspace, "a.ts");
		const fake = await createProtocolServer(transport, {
			capabilities,
			routes: {
				"textDocument/diagnostic": (message, socket) => send(socket, { id: message.id, result: { kind: "full", items: [diagnostic("missing Foo", 0)] } }),
				"textDocument/codeAction": () => {},
			},
		});
		const manager = await createManager(transport, fake, { diagnostics: { max_wait_seconds: 0.05 } });
		const result = await manager.afterMutation({ workspaceRoot: transport.workspace, created: false, filePath, content: "Foo();\n" });
		expect(result).toMatchObject({ status: "errors", items: [{ message: "missing Foo" }] });
		expect(result?.items[0]).not.toHaveProperty("hint");
		await fake.cancelled;
	});

	it("同文件的下一次保存仍在诊断时，前一次写入按提示预算返回，不为旧正文请求 quickfix", async () => {
		const firstPull = deferred<void>();
		const releaseFirst = deferred<void>();
		const releaseSecond = deferred<void>();
		let pulls = 0;
		const fake = await createProtocolServer(transport, {
			capabilities,
			routes: { "textDocument/diagnostic": async (message, socket) => {
				const first = ++pulls === 1;
				if (first) firstPull.resolve();
				await (first ? releaseFirst : releaseSecond).promise;
				send(socket, { id: message.id, result: { kind: "full", items: first ? [diagnostic("missing Foo", 0)] : [] } });
			} },
		});
		const manager = await createManager(transport, fake);
		const write = { workspaceRoot: transport.workspace, filePath: path.join(transport.workspace, "a.ts"), content: "Foo();", created: true };
		const first = manager.afterMutation(write);
		await firstPull.promise;
		const second = manager.afterMutation({ ...write, created: false, content: "" });
		releaseFirst.resolve();
		try { expect(await first).toMatchObject({ status: "errors", items: [{ message: "missing Foo" }] }); }
		finally { releaseSecond.resolve(); }
		expect(await second).toMatchObject({ status: "clean" });
		expect(fake.methods).not.toContain("textDocument/codeAction");
	});

	it("当前文件和所有关联文件的诊断不按数量截断，关联错误仍按基线筛选", async () => {
		const root = transport.workspace;
		const filePath = path.join(root, "api.ts");
		const callerUri = pathToFileUri(path.join(root, "a-caller.ts"));
		const local = Array.from({ length: 12 }, (_, line) => diagnostic(`local error ${line}`, line));
		const report = (message: string, line: number) => ({ kind: "full", items: [diagnostic(message, line)] });
		let pulls = 0;
		const fake = await createProtocolServer(transport, {
			capabilities: { ...capabilities, codeActionProvider: false },
			routes: { "textDocument/diagnostic": (message, socket) => {
				pulls += 1;
				send(socket, { id: message.id, result: { kind: "full", items: pulls === 1 ? [] : local, relatedDocuments: pulls === 1
					? { [callerUri]: report("old error", 0) }
					: {
						[callerUri]: { kind: "full", items: [diagnostic("old error", 4), diagnostic("argument type changed", 5)] },
						...Object.fromEntries(["b", "c", "d", "e"].map((name) => [pathToFileUri(path.join(root, `${name}.ts`)), report("newly observed error", 0)])),
						[pathToFileUri(path.join(root, "../outside.ts"))]: report("outside error", 0),
					},
				} });
			} },
		});
		const manager = await createManager(transport, fake);
		await manager.afterMutation({ workspaceRoot: root, created: false, filePath: path.join(root, "types.ts"), content: "export type Value = string;\n" });
		const baseline = await manager.beforeMutation({ workspaceRoot: root, filePath });
		if (baseline === undefined) throw new Error("missing baseline");
		const result = await manager.afterMutation({ workspaceRoot: root, created: false, filePath, content: "export function api(value: number) {}\n", baseline });
		expect(result?.items.map((item) => item.message)).toEqual(local.map((item) => item.message));
		expect(result).toMatchObject({ status: "errors", baseline: "unknown", related: [
			{ path: "a-caller.ts", baseline: "known", items: [{ message: "argument type changed" }] },
			...["b.ts", "c.ts", "d.ts", "e.ts"].map((path) => ({ path, baseline: "unknown", items: [{ message: "newly observed error" }] })),
		] });
		expect(fake.methods.filter((method) => method === "textDocument/diagnostic")).toHaveLength(2);
		expect(fake.methods).not.toContain("workspace/diagnostic");
	});

	it("同批次关联诊断去重，并排除本批次已修改的文件", async () => {
		const root = transport.workspace;
		const a = path.join(root, "a.ts");
		const b = path.join(root, "b.ts");
		const callerUri = pathToFileUri(path.join(root, "caller.ts"));
		const fake = await createProtocolServer(transport, {
			capabilities,
			routes: { "textDocument/diagnostic": (message, socket) => send(socket, {
				id: message.id, result: { kind: "full", items: [], relatedDocuments: {
					[callerUri]: { kind: "full", items: [diagnostic("caller error", 0)] },
					[pathToFileUri(b)]: { kind: "full", items: [diagnostic("intermediate error", 0)] },
				} },
			}) },
		});
		const manager = await createManager(transport, fake);
		const results = await manager.afterMutationBatch([a, b].map((filePath) => ({ workspaceRoot: root, created: false, filePath, content: "export const value = 1;\n" })));
		expect(results.flatMap((result) => result?.related ?? [])).toEqual([
			{ path: "caller.ts", baseline: "unknown", items: [expect.objectContaining({ message: "caller error" })] },
		]);
	});
});
