import { mkdir, symlink, writeFile } from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LspFileOperations } from "../../../../src/harness/workspace/lsp/file-operations.ts";
import { lspOperations } from "../../../helpers/lsp.ts";
import { createCrudTestContext } from "./crud-fixtures.ts";
import { expectSuccess } from "./result-fixtures.ts";

const afterMutation = vi.fn<LspFileOperations["afterMutation"]>();
const codeAnalysis = vi.fn<LspFileOperations["codeAnalysis"]>();
const prepareCodeAnalysis = vi.fn<LspFileOperations["prepareCodeAnalysis"]>();
const { file, external, seed, useConfig, seedRead, write, edit, search } = createCrudTestContext("lsp-hooks",
	lspOperations({ afterMutation, codeAnalysis, prepareCodeAnalysis }));
const ignore = { builtin_profile: "none", gitignore: false };

beforeEach(async () => {
	await useConfig({ ignore });
	afterMutation.mockReset().mockResolvedValue(undefined);
	codeAnalysis.mockReset().mockResolvedValue(undefined);
	prepareCodeAnalysis.mockReset().mockResolvedValue(undefined);
});

describe("file-tools lsp hooks", () => {
	it("write 返回 diagnostics 但不改变 written 状态，并区分 create/change", async () => {
		afterMutation.mockResolvedValue(diagnostics("errors"));
		await expect(write({ path: "a.ts", content: "const x = 1;\n" })).resolves.toMatchObject({
			status: "written",
			path: "a.ts",
			lsp: { diagnostics: { status: "errors", file_errors: 1 } },
		});
		await expect(write({ path: "a.ts", content: "const x = 2;\n" })).resolves.toMatchObject({
			status: "written",
			action: "modify",
		});
		expect(afterMutation.mock.calls.map(([input]) => input.created)).toEqual([true, false]);
		afterMutation.mockRejectedValueOnce(new Error("LSP unavailable"));
		await expect(write({ path: "b.ts", content: "" })).resolves.toMatchObject({ status: "written" });
	});

	it("跨文件诊断遵循受阻路径、忽略规则和符号链接边界", async () => {
		await useConfig({ blocked_path: ["blocked.ts"], ignored_path: ["ignored.ts"], ignore });
		for (const name of ["caller.ts", "blocked.ts", "ignored.ts"]) await seed(name, "bad();\n");
		await writeFile(external("external.ts"), "bad();\n");
		await symlink(external("external.ts"), file("linked.ts"));
		afterMutation.mockResolvedValue({ ...diagnostics("errors"), related: ["caller.ts", "blocked.ts", "ignored.ts", "linked.ts", "../external.ts", "missing.ts"].map(path => ({
			path, baseline: "unknown", items: diagnostics("errors").items,
		})) });
		const result = expectSuccess(await write({ path: "a.ts", content: "export const value = 1;\n" }));
		expect(result.lsp?.diagnostics?.related?.map(item => item.path)).toEqual(["caller.ts"]);
	});

	it("edit 只在成功写盘后调用 diagnostics hook", async () => {
		await seedRead("a.ts", "const oldName = 1;\n");
		afterMutation.mockResolvedValue(diagnostics("warnings"));
		await expect(edit({ path: "a.ts", edits: [{ old: "oldName", new: "newName" }] })).resolves.toMatchObject({
			status: "applied",
			lsp: { diagnostics: { status: "warnings", file_warnings: 1 } },
		});
		await expect(edit({ path: "a.ts", edits: [{ old: "missing", new: "x" }] })).resolves.toMatchObject({ status: "failed" });
		expect(afterMutation).toHaveBeenCalledOnce();
	});

	it("edit 为多行替换、删除和相邻修改传递合并后的 changed ranges", async () => {
		const source = "top\nalpha\nmiddle-a\nmiddle-b\ndelete\nomega\nend\n";
		await seedRead("ranges.ts", source);
		await expect(edit({
			path: "ranges.ts",
			edits: [
				{ old: "alpha", new: "ALPHA\nEXTRA" },
				{ old: "delete", new: "" },
				{ old: "omega", new: "OMEGA" },
			],
		})).resolves.toMatchObject({ status: "applied", replacements: 3 });

		expect(afterMutation.mock.calls[0]?.[0].changedRanges).toEqual([{ startLine: 2, endLine: 3 }, { startLine: 6, endLine: 7 }]);
	});

	it.skipIf(process.platform === "win32")("grep 不用歧义路径预热或分析，仍分析同批其他文件", async () => {
		for (const name of ["a/b.ts", "a\\b.ts", "other.ts"]) await seed(name, "const foo = 1;\n");
		for (const query of ["foo", "MissingSymbol"]) expectSuccess(await search({ path: ["."], query }));
		expect(prepareCodeAnalysis.mock.calls.map(([input]) => input.paths)).toEqual([["other.ts"], ["other.ts"]]);
		expect(analysisPaths()).toEqual([["other.ts"], ["other.ts"]]);
	});

	it("grep 为零命中查询仅传递可分析文件，空目录跳过 LSP", async () => {
		await seed("mixed/a.ts", "export const target = 1;\n");
		await seed("mixed/b.py", "target = 1\n");
		const query = "references to MissingTarget";
		const missing = await search({ path: ["mixed"], query });
		expect(missing).toMatchObject({ status: "success", regions: [] });
		await search({ path: ["mixed"], query, glob: "*.ts" });
		await mkdir(file("empty"));
		const empty = await search({ path: ["empty"], query });
		expect(empty).toMatchObject({ status: "success", regions: [] });
		expect(analysisPaths()).toEqual([["mixed/a.ts", "mixed/b.py"], ["mixed/a.ts"]]);
	});
});

function analysisPaths() {
	return codeAnalysis.mock.calls.map(([{ targets }]) => targets.map(target => target.path).sort());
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
