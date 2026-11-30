import { openTestFiles } from "../../helpers/file-config.ts";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { editFile } from "../../../src/harness/file-tools/edit/command.ts";
import { grepWorkspaceFiles } from "../../helpers/grep-tool.ts";
import { LocalFileTools } from "../../../src/harness/file-tools/pi/local-tools.ts";
import { generateDiffString } from "@earendil-works/pi-coding-agent";
import { bindFileLsp } from "../../../src/harness/file-tools/pi/lsp.ts";
import { createMutationProgress } from "../../../src/harness/file-tools/pi/progress.ts";
import { readWorkspaceFile } from "../../helpers/read-tool.ts";
import { writeFile as writeFileCommand } from "../../../src/harness/file-tools/write/command.ts";
import type { ToolOutcome } from "../../../src/harness/file-tools/shared/result.ts";
import type { GrepSuccess } from "../../../src/harness/file-tools/grep/types.ts";
import type { LspFileOperations } from "../../../src/harness/lsp/file-operations.ts";
import { invokeFile } from "../../helpers/file-invocation.ts";
import { preserveEnv, useTempDir } from "../../helpers/lifecycle.ts";
import { lspOperations } from "../../helpers/lsp.ts";

let workspace: string;
let outside: string;
let host: LocalFileTools;
const documentAnalysis = vi.fn<LspFileOperations["documentAnalysis"]>();
const workspaceTemp = useTempDir("o-pi-lsp-hooks-");
const configTemp = useTempDir("o-pi-lsp-hooks-config-");
preserveEnv("PI_FILE_TOOLS_CONFIG", "PI_LSP_CONFIG");

beforeEach(async () => {
	workspace = workspaceTemp.path;
	outside = configTemp.path;
	const config = path.join(outside, "file-tools.jsonc");
	await writeFile(config, JSON.stringify({ ignore: { builtin_profile: "none", gitignore: false } }));
	process.env.PI_FILE_TOOLS_CONFIG = config;
	documentAnalysis.mockReset().mockResolvedValue(undefined);
	host = new LocalFileTools(lspOperations({ documentAnalysis }));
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
		await writeFile(path.join(outside, "file-tools.jsonc"), JSON.stringify({ limits: { read_lines: 1 } }));
		await read();
		expect(documentAnalysis).toHaveBeenCalledTimes(2);
	});

	it("read 附加 partial enclosing symbol，hook 失败时仍成功", async () => {
		await writeFile(path.join(workspace, "a.ts"), "function demo() {\n  return 1;\n}\n");
		await expect(readWorkspaceFile(workspace, { path: "a.ts", lines: "2" }, {
			structure: {
				async context(input) {
					expect(input.partial).toBe(true);
					return { enclosing_symbol: { name: "demo", kind: "function", line: 1, end_line: 3 } };
				},
			},
		})).resolves.toMatchObject({
			path: "a.ts",
			segments: [{ structure: { enclosing_symbol: { name: "demo" } } }],
		});

		await expect(readWorkspaceFile(workspace, { path: "a.ts", lines: "2-" }, {
			structure: { async context() { throw new Error("unavailable"); } },
		})).resolves.toMatchObject({ path: "a.ts" });
	});

	it("write 返回 diagnostics 但不改变 written 状态，并区分 create/change", async () => {
		const createdEvents: boolean[] = [];
		const hooks: Partial<LspFileOperations> = {
			async afterMutation(input) {
				createdEvents.push(input.created);
				return diagnostics("errors");
			},
		};
		await expect(writeWithHooks({ path: "a.ts", content: "const x = 1;\n" }, hooks)).resolves.toMatchObject({
			status: "written",
			path: "a.ts",
			lsp: { diagnostics: { status: "errors", file_errors: 1 } },
		});
		await expect(writeWithHooks({ path: "a.ts", content: "const x = 2;\n" }, hooks)).resolves.toMatchObject({
			status: "written",
			action: "modify",
		});
		expect(createdEvents).toEqual([true, false]);
		await expect(writeWithHooks({ path: "b.ts", content: "" }, throwingHooks())).resolves.toMatchObject({ status: "written" });
	});

	it("跨文件诊断遵循受阻路径、忽略规则和符号链接边界", async () => {
		const config = path.join(outside, "file-tools.jsonc");
		await writeFile(config, JSON.stringify({
			blocked_path: ["blocked.ts"], ignored_path: ["ignored.ts"],
			ignore: { builtin_profile: "none", gitignore: false },
		}));
		for (const name of ["caller.ts", "blocked.ts", "ignored.ts"]) await writeFile(path.join(workspace, name), "bad();\n");
		await writeFile(path.join(outside, "external.ts"), "bad();\n");
		await symlink(path.join(outside, "external.ts"), path.join(workspace, "linked.ts"));
		const result = await writeWithHooks({ path: "a.ts", content: "export const value = 1;\n" }, {
			async afterMutation() {
				return { ...diagnostics("errors"), related: ["caller.ts", "blocked.ts", "ignored.ts", "linked.ts", "../external.ts", "missing.ts"].map((path) => ({
					path, baseline: "unknown" as const, items: diagnostics("errors").items,
				})) };
			},
		});
		expect(result).toMatchObject({ status: "written", lsp: { diagnostics: { related: [{ path: "caller.ts" }] } } });
		if (result.status !== "written") throw new Error("write failed");
		expect(result.lsp?.diagnostics?.related).toHaveLength(1);
	});

	it("edit 只在成功写盘后调用 diagnostics hook", async () => {
		await writeFile(path.join(workspace, "a.ts"), "const oldName = 1;\n");
		await readWorkspaceFile(workspace, { path: "a.ts" }, { host, sessionId: "lsp-hooks" });
		const hooks = { afterMutation: vi.fn(async () => diagnostics("warnings")) };
		await expect(editWithHooks({ path: "a.ts", edits: [{ old: "oldName", new: "newName" }] }, hooks)).resolves.toMatchObject({
			status: "applied",
			lsp: { diagnostics: { status: "warnings", file_warnings: 1 } },
		});
		await expect(editWithHooks({ path: "a.ts", edits: [{ old: "missing", new: "x" }] }, hooks)).resolves.toMatchObject({ status: "failed" });
		expect(hooks.afterMutation).toHaveBeenCalledOnce();
	});

	it("edit 为多行替换、删除和相邻修改传递合并后的 changed ranges", async () => {
		const source = "top\nalpha\nmiddle-a\nmiddle-b\ndelete\nomega\nend\n";
		await writeFile(path.join(workspace, "ranges.ts"), source);
		await readWorkspaceFile(workspace, { path: "ranges.ts" }, { host, sessionId: "lsp-hooks" });
		const changedRanges: Array<readonly { startLine: number; endLine: number }[]> = [];
		const hooks: Partial<LspFileOperations> = {
			async afterMutation(input) {
				changedRanges.push(input.changedRanges ?? []);
				return undefined;
			},
		};

		await expect(editWithHooks({
			path: "ranges.ts",
			edits: [
				{ old: "alpha", new: "ALPHA\nEXTRA" },
				{ old: "delete", new: "" },
				{ old: "omega", new: "OMEGA" },
			],
		}, hooks)).resolves.toMatchObject({ status: "applied", replacements: 3 });

		expect(changedRanges).toEqual([[{ startLine: 2, endLine: 3 }, { startLine: 6, endLine: 7 }]]);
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

	it("grep 为零命中 related 查询向 LSP 传递过滤后的实际路径", async () => {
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
		await grepWorkspaceFiles(workspace, { path: ["empty"], query: "references to MissingTarget" }, undefined, { lsp: hooks });
		expect(seenPaths).toEqual([
			["mixed/a.ts", "mixed/b.py"],
			["mixed/a.ts"],
			[],
		]);
		expect(seenSignals).toHaveLength(3);
		expect(seenSignals.every((signal) => signal instanceof AbortSignal)).toBe(true);
	});

});

async function writeWithHooks(params: { path: string; content: string }, hooks: Partial<LspFileOperations>) {
	const opened = await openTestFiles(host, { cwd: workspace, sessionId: "lsp-hooks" });
	if ("status" in opened) return opened;
	try {
		const diagnostics = bindFileLsp(opened, lspOperations(hooks)).diagnostics(createMutationProgress(undefined));
		return await writeFileCommand(params, {
			...opened,
			diff: generateDiffString,
			diagnostics,
		});
	} finally {
		opened.dispose();
	}
}

async function editWithHooks(params: { path: string; edits: Array<{ old: string; new: string }> }, hooks: Partial<LspFileOperations>) {
	const opened = await openTestFiles(host, { cwd: workspace, sessionId: "lsp-hooks" });
	if ("status" in opened) return opened;
	try {
		const diagnostics = bindFileLsp(opened, lspOperations(hooks)).diagnostics(createMutationProgress(undefined));
		return await editFile(params, {
			...opened,
			diff: generateDiffString,
			diagnostics,
		});
	} finally {
		opened.dispose();
	}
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

function throwingHooks(): Partial<LspFileOperations> {
	return {
		async documentAnalysis() {
			throw new Error("lsp unavailable");
		},
		async afterMutation() {
			throw new Error("lsp timeout");
		},
		async beforeMutation() {
			throw new Error("lsp unavailable");
		},
		async codeAnalysis() {
			throw new Error("lsp unavailable");
		},
	};
}

function expectGrepSuccess(result: ToolOutcome<GrepSuccess>): GrepSuccess {
	if (result.status === "failed") throw new Error(result.error.message);
	return result;
}
