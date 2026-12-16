import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { grepWorkspaceFiles } from "../../../helpers/grep-tool.ts";
import { LocalFileTools } from "../../../../src/harness/tools/files/workspace/local-tools.ts";
import type { LspFileOperations } from "../../../../src/harness/workspace/lsp/file-operations.ts";
import { executeFile, invokeFile } from "../../../helpers/file-invocation.ts";
import { useTestConfigs, useTempDir } from "../../../helpers/lifecycle.ts";
import { lspOperations } from "../../../helpers/lsp.ts";
import { expectGrepSuccess } from "./grep/fixtures.ts";
import type { FileCall } from "../../../../src/harness/tools/files/workspace/calls.ts";

let workspace: string;
let outside: string;
let host: LocalFileTools;
const documentAnalysis = vi.fn<LspFileOperations["documentAnalysis"]>();
const afterMutation = vi.fn<LspFileOperations["afterMutation"]>();
const workspaceTemp = useTempDir("o-pi-lsp-hooks-");
const configTemp = useTempDir("o-pi-lsp-hooks-config-");
const configFile = useTestConfigs();

beforeEach(async () => {
	workspace = workspaceTemp.path;
	outside = configTemp.path;
	const config = configFile("file-tools");
	await writeFile(config, JSON.stringify({ ignore: { builtin_profile: "none", gitignore: false } }));
	documentAnalysis.mockReset().mockResolvedValue(undefined);
	afterMutation.mockReset().mockResolvedValue(undefined);
	host = new LocalFileTools(lspOperations({ documentAnalysis, afterMutation }));
});

afterEach(() => { host.dispose(); vi.restoreAllMocks(); });

describe("file-tools lsp hooks", () => {
	it("read 只为 partial 或截断内容请求结构，完整读取不启动分析", async () => {
		await writeFile(path.join(workspace, "a.ts"), "function demo() {\n  return 1;\n}\n");
		const read = (lines?: string) => invokeFile(["read", { path: "a.ts", ...(lines === undefined ? {} : { lines }) }], {
			host, cwd: workspace, sessionId: "read-hooks",
			pathAccess: { mounts: [], managedSchemes: [] },
		});
		await read("2");
		expect(documentAnalysis).toHaveBeenCalledTimes(1);
		await read();
		expect(documentAnalysis).toHaveBeenCalledTimes(1);
		await writeFile(configFile("file-tools"), JSON.stringify({ limits: { read_lines: 1 } }));
		await read();
		expect(documentAnalysis).toHaveBeenCalledTimes(2);
	});

	it("write 返回 diagnostics 但不改变 written 状态，并区分 create/change", async () => {
		afterMutation.mockResolvedValue(diagnostics("errors"));
		await expect(run("write", { path: "a.ts", content: "const x = 1;\n" })).resolves.toMatchObject({
			status: "written",
			path: "a.ts",
			lsp: { diagnostics: { status: "errors", file_errors: 1 } },
		});
		await expect(run("write", { path: "a.ts", content: "const x = 2;\n" })).resolves.toMatchObject({
			status: "written",
			action: "modify",
		});
		expect(afterMutation.mock.calls.map(([input]) => input.created)).toEqual([true, false]);
		afterMutation.mockRejectedValueOnce(new Error("LSP unavailable"));
		await expect(run("write", { path: "b.ts", content: "" })).resolves.toMatchObject({ status: "written" });
	});

	it("跨文件诊断遵循受阻路径、忽略规则和符号链接边界", async () => {
		const config = configFile("file-tools");
		await writeFile(config, JSON.stringify({
			blocked_path: ["blocked.ts"], ignored_path: ["ignored.ts"],
			ignore: { builtin_profile: "none", gitignore: false },
		}));
		for (const name of ["caller.ts", "blocked.ts", "ignored.ts"]) await writeFile(path.join(workspace, name), "bad();\n");
		await writeFile(path.join(outside, "external.ts"), "bad();\n");
		await symlink(path.join(outside, "external.ts"), path.join(workspace, "linked.ts"));
		afterMutation.mockResolvedValue({ ...diagnostics("errors"), related: ["caller.ts", "blocked.ts", "ignored.ts", "linked.ts", "../external.ts", "missing.ts"].map(path => ({
			path, baseline: "unknown", items: diagnostics("errors").items,
		})) });
		const result = await run("write", { path: "a.ts", content: "export const value = 1;\n" });
		expect(result).toMatchObject({ status: "written", lsp: { diagnostics: { related: [{ path: "caller.ts" }] } } });
		if (result.status !== "written") throw new Error("write failed");
		expect(result.lsp?.diagnostics?.related).toHaveLength(1);
	});

	it("edit 只在成功写盘后调用 diagnostics hook", async () => {
		await writeFile(path.join(workspace, "a.ts"), "const oldName = 1;\n");
		await run("read", { path: "a.ts" });
		afterMutation.mockResolvedValue(diagnostics("warnings"));
		await expect(run("edit", { path: "a.ts", edits: [{ old: "oldName", new: "newName" }] })).resolves.toMatchObject({
			status: "applied",
			lsp: { diagnostics: { status: "warnings", file_warnings: 1 } },
		});
		await expect(run("edit", { path: "a.ts", edits: [{ old: "missing", new: "x" }] })).resolves.toMatchObject({ status: "failed" });
		expect(afterMutation).toHaveBeenCalledOnce();
	});

	it("edit 为多行替换、删除和相邻修改传递合并后的 changed ranges", async () => {
		const source = "top\nalpha\nmiddle-a\nmiddle-b\ndelete\nomega\nend\n";
		await writeFile(path.join(workspace, "ranges.ts"), source);
		await run("read", { path: "ranges.ts" });
		await expect(run("edit", {
			path: "ranges.ts",
			edits: [
				{ old: "alpha", new: "ALPHA\nEXTRA" },
				{ old: "delete", new: "" },
				{ old: "omega", new: "OMEGA" },
			],
		})).resolves.toMatchObject({ status: "applied", replacements: 3 });

		expect(afterMutation.mock.calls[0]?.[0].changedRanges).toEqual([{ startLine: 2, endLine: 3 }, { startLine: 6, endLine: 7 }]);
	});

	it("grep 本地零结果请求 LSP code analysis", async () => {
		await mkdir(path.join(workspace, "src"));
		await writeFile(path.join(workspace, "src", "target.ts"), "export const unrelated = 1;\n");
		const codeAnalysis = vi.fn(async () => undefined);
		const hooks: Partial<LspFileOperations> = {
			codeAnalysis,
		};
		const result = expectGrepSuccess(await grepWorkspaceFiles(workspace, { path: ["src"], query: "RemoteSymbol" }, undefined, { lsp: hooks }));
		expect(result.regions).toEqual([]);
		expect(codeAnalysis).toHaveBeenCalledOnce();
	});

	it.skipIf(process.platform === "win32")("grep 不用歧义路径预热或分析，仍分析同批其他文件", async () => {
		await mkdir(path.join(workspace, "a"));
		for (const name of ["a/b.ts", "a\\b.ts", "other.ts"]) await writeFile(path.join(workspace, name), "const foo = 1;\n");
		const hooks: Partial<LspFileOperations> = {
			prepareCodeAnalysis: vi.fn(async () => {}),
			codeAnalysis: vi.fn(async () => undefined),
		};
		for (const query of ["foo", "MissingSymbol"]) {
			expectGrepSuccess(await grepWorkspaceFiles(workspace, { path: ["."], query }, undefined, { lsp: hooks }));
		}
		for (const call of [1, 2]) {
			expect(hooks.prepareCodeAnalysis).toHaveBeenNthCalledWith(call, expect.objectContaining({ paths: ["other.ts"] }));
			expect(hooks.codeAnalysis).toHaveBeenNthCalledWith(call, expect.objectContaining({ targets: [expect.objectContaining({ path: "other.ts" })] }));
		}
	});

	it("grep 为零命中查询仅传递可分析文件，空目录跳过 LSP", async () => {
		await mkdir(path.join(workspace, "mixed"));
		await writeFile(path.join(workspace, "mixed", "a.ts"), "export const target = 1;\n");
		await writeFile(path.join(workspace, "mixed", "b.py"), "target = 1\n");
		const seenPaths: string[][] = [];
		const seenSignals: Array<AbortSignal | undefined> = [];
		const hooks: Partial<LspFileOperations> = {
			async codeAnalysis(input) {
				seenPaths.push(input.targets.map((target) => target.path).sort());
				seenSignals.push(input.signal);
				return undefined;
			},
		};
		const controller = new AbortController();
		await grepWorkspaceFiles(workspace, { path: ["mixed"], query: "references to MissingTarget" }, controller.signal, { lsp: hooks });
		await grepWorkspaceFiles(workspace, { path: ["mixed"], query: "references to MissingTarget", glob: "*.ts" }, undefined, { lsp: hooks });
		await mkdir(path.join(workspace, "empty"));
		const empty = await grepWorkspaceFiles(workspace, { path: ["empty"], query: "references to MissingTarget" }, undefined, { lsp: hooks });
		expect(empty).toMatchObject({ status: "success", regions: [] });
		expect(seenPaths).toEqual([
			["mixed/a.ts", "mixed/b.py"],
			["mixed/a.ts"],
		]);
		expect(seenSignals).toHaveLength(2);
		expect(seenSignals.every((signal) => signal instanceof AbortSignal)).toBe(true);
	});

});

function run<C extends FileCall>(...call: C) {
	return executeFile(call, { host, cwd: workspace, sessionId: "lsp-hooks" });
}

function diagnostics(status: "errors" | "warnings") {
	return {
		status,
		file_errors: status === "errors" ? 1 : 0,
		file_warnings: status === "warnings" ? 1 : 0,
		baseline: "known" as const,
		items: [{ severity: status === "errors" ? "error" as const : "warning" as const, line: 1, column: 1, message: "diagnostic" }],
	};
}
