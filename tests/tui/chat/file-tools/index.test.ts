import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { initTheme, keyHint, keyText, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { theme } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { stripTerminalSequences, Text, type Component } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { registerToolRenderers } from "../../../../src/tui/chat/tool-renderers.ts";
import { useTempDir } from "../../../helpers/lifecycle.ts";

const editCardTemp = useTempDir("o-pi-edit-card-");

describe("file-tools extension renderers", () => {
	beforeAll(() => initTheme());
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	rendererTest("失败和部分结果保持正确状态且不丢失错误信息", async ({ registered }) => {
		const failure = {
			status: "failed" as const,
			error: { code: "INVALID_PATH", message: "path must be workspace-relative.", path: "src/missing" },
		};

		for (const toolName of ["ls", "find", "grep", "read"]) {
			const output = renderToolResult(registered, toolName, failure, { expanded: true });
			for (const value of ["INVALID_PATH", "src/missing"]) expect(output).toContain(value);
		}

		const partial = renderToolResult(registered, "grep", undefined, {
			isPartial: true,
			content: [{ type: "text", text: "" }],
			width: 80,
			context: { args: { query: "auth", path: ["src"] }, cwd: "/repo", lastComponent: undefined },
		});
		expect(partial.length).toBeGreaterThan(0);
		expect(partial).not.toContain("error");
	});

	rendererTest("展开 edit 和 write 卡片可看到超过八条的所有诊断", ({ registered }) => {
		const items = Array.from({ length: 12 }, (_, i) => ({ severity: "error", line: i + 1, column: 1, message: `problem [${i}]` }));
		const diagnostics = { status: "errors", baseline: "unknown", file_errors: items.length, file_warnings: 0, items };
		for (const [tool, details] of [["edit", { status: "applied", replacements: 1 }], ["write", { status: "written", bytes: 10 }]] as const) {
			const output = renderToolResult(registered, tool, { ...details, path: "a.ts", diff: "", lsp: { diagnostics } }, { expanded: true });
			for (const item of items) expect(output).toContain(item.message);
			expect(output).not.toContain("more diagnostics");
		}
	});

	rendererTest("edit 自绘卡片在创建和复用时应用 outputPad", ({ registered }) => {
		const edit = registered.find((tool) => tool.name === "edit");
		const args = { path: "app.ts", edits: [] };
		const state = {};
		const call = edit?.renderCall?.(args, theme, renderContext({ state, isPartial: true, argsComplete: false, outputPad: 0 }));
		expect(stripTerminalSequences(call?.render(80)[1] ?? "")).toMatch(/^\S+ edit/);
		const padded = edit?.renderCall?.(args, theme, renderContext({ state, lastComponent: call, isPartial: true, argsComplete: false, outputPad: 3 }));
		expect(padded).toBe(call);
		expect(stripTerminalSequences(padded?.render(80)[1] ?? "")).toMatch(/^ {3}\S+ edit/);
		const result = { content: [], details: { status: "failed", error: { code: "INVALID_OPERATION", message: "bad" } } };
		const context = renderContext({ state, args, outputPad: 0 });
		const output = edit?.renderResult?.(result, context, theme, context);
		expect(stripTerminalSequences(output?.render(80)[1] ?? "")).toMatch(/^\S+ edit/);
		const next = renderContext({ state, args, outputPad: 2, lastComponent: output });
		const reused = edit?.renderResult?.(result, next, theme, next);
		expect(reused).toBe(output);
		expect(stripTerminalSequences(reused?.render(80)[1] ?? "")).toMatch(/^ {2}\S+ edit/);
	});

	rendererTest("find 展开结果保留匹配和部分 scope 错误", async ({ registered }) => {
		const output = renderToolResult(registered, "find", {
			status: "success",
			query: "main",
			path: ".",
			paths: ["."],
			total_candidates: 1,
			total_matches: 1,
			returned_matches: 1,
			matches: [{ path: "src/main.ts", kind: "file" }],
			stats: { traversed_entries: 1, ignored_entries: 0, skipped_entries: 0 },
			truncated_by: [],
			scope_errors: [{ path: "missing", error: { code: "PATH_NOT_FOUND", message: "missing" } }],
		}, { expanded: true });

		for (const value of ["src/main.ts", "missing", "PATH_NOT_FOUND"]) expect(output).toContain(value);
	});

	rendererTest("read 多片段摘要和展开内容都保留真实范围", async ({ registered }) => {
		const details = {
			path: "ranges.txt", segments: [
				{ start_line: 1, end_line: 1, content: "one\n" },
				{ start_line: 8, end_line: 9, content: "eight\nnine\n" },
			],
			total_lines: 10, size_bytes: 50, version: "v", encoding: "utf-8", newline: "lf", bom: false, truncated: false,
		};
		const collapsed = renderToolResult(registered, "read", details, { width: 150 });
		expect(collapsed).toContain("1-1,8-9/10");
		const expanded = renderToolResult(registered, "read", details, { width: 150, expanded: true });
		expect(expanded).toContain('<lines range="8-9">');
		expect(expanded).toContain("eight");
	});

	rendererTest("PDF 展开与折叠都不泄露 Base64", async ({ registered }) => {
		const details = {
			path: "docs/spec.pdf",
			media_type: "pdf",
			mime_type: "application/pdf",
			size_bytes: 2048,
			version: "version",
			total_pages: 10,
			truncated: true,
			continuation: { pages: "4-10" },
			metadata: { title: "Private title", author: "Private author" },
			pages: [
				{
					number: 2,
					label: "ii",
					width_points: 300,
					height_points: 200,
					rotation: 0,
					image: { data: "secret-page-two-base64", mime_type: "image/png" },
					hints: ["[Image resized to 600x400.]"],
				},
				{
					number: 3,
					label: "3",
					width_points: 400,
					height_points: 300,
					rotation: 90,
					image: { data: "secret-page-three-base64", mime_type: "image/jpeg" },
				},
			],
		};
		const collapsed = renderToolResult(registered, "read", details, {
			args: { path: "docs/spec.pdf", pages: "2-3" },
			width: 50,
		});
		expect(collapsed).not.toContain("secret-page");

		const expanded = renderToolResult(registered, "read", details, {
			expanded: true,
			args: { path: "docs/spec.pdf", pages: "2-3" },
			content: [
				{ type: "text", text: '<pdf path="docs/spec.pdf"/>' },
				{ type: "image", data: "secret-page-two-base64", mimeType: "image/png" },
			],
			width: 50,
		});
		expect(expanded).toContain("600x400");
		expect(expanded).not.toContain("secret-page");
	});

	rendererTest("write 流式更新和完整参数均委托原生调用渲染", ({ registered, nativeWrite }) => {
		const write = registered.slice().reverse().find((tool) => tool.name === "write");
		expect(write?.renderCall).toBe(nativeWrite.renderCall);
		const state = {};
		let lastComponent: Component | undefined;
		for (const content of ["", "// first line", "// first line\n// second line"]) {
			lastComponent = write?.renderCall?.({ path: "app.ts", content }, theme, renderContext({
				cwd: editCardTemp.path, argsComplete: false, expanded: true, isPartial: true, state, lastComponent,
			}));
			expect(nativeWrite.renderCall).toHaveBeenLastCalledWith({ path: "app.ts", content }, theme,
				expect.objectContaining({ argsComplete: false, state }));
		}
		const completed = write?.renderCall?.({ path: "app.ts", content: "// first line\n// second line" }, theme, renderContext({
			cwd: editCardTemp.path, argsComplete: true, expanded: true, isPartial: true, state, lastComponent,
		}));
		expect(completed?.render(80).join("\n")).toContain("native write");
		expect(nativeWrite.renderCall).toHaveBeenLastCalledWith({ path: "app.ts", content: "// first line\n// second line" }, theme,
			expect.objectContaining({ argsComplete: true, state }));
	});

	rendererTest("edit 预览异步刷新，折叠时隐藏 diff，展开时恢复", async ({ registered }) => {
		const cwd = editCardTemp.path;
		await writeFile(join(cwd, "app.ts"), "old\n", "utf8");
		const edit = registered.slice().reverse().find((tool) => tool.name === "edit");
		const invalidContext = {
			argsComplete: true,
			cwd,
			expanded: true,
			invalidate: vi.fn(),
			isPartial: true,
			lastComponent: undefined,
			state: {},
		};
		const invalidArgs = { path: "app.ts", edits: [] };
		const invalidCall = edit?.renderCall?.(invalidArgs, theme, renderContext(invalidContext));
		await vi.waitFor(() => expect(invalidContext.invalidate).toHaveBeenCalledOnce());
		const failedPreview = edit?.renderCall?.(invalidArgs, theme, renderContext({ ...invalidContext, lastComponent: invalidCall }));
		expect(failedPreview?.render(80).join("\n")).toContain("INVALID_OPERATION");
		const { previewEditWorkspace } = await import("../../../../src/harness/file-tools/pi/preview-edit.ts");
		for (const invalid of [
			{ path: "app.ts", edits: [{ old: "", new: "new" }] },
			{ path: "", edits: [{ old: "old", new: "new" }] },
			{ path: "app.ts", edits: [{ old: "old", new: "new", extra: true }] },
			{ path: "app.ts", edits: [{ old: "old", new: "new" }], extra: true },
		]) await expect(previewEditWorkspace(cwd, invalid)).resolves.toMatchObject({ status: "failed", error: { code: "INVALID_OPERATION" } });

		const args = { path: "app.ts", edits: [{ old: "old", new: "new" }] };
		const state: { callComponent?: { postProcess?: unknown } } = {};
		const context = {
			args,
			argsComplete: true,
			cwd,
			expanded: false,
			invalidate: vi.fn(),
			isPartial: true,
			lastComponent: undefined,
			state,
		};

		const first = edit?.renderCall?.(args, theme, renderContext(context));
		await vi.waitFor(() => expect(context.invalidate).toHaveBeenCalled());
		const collapsed = edit?.renderCall?.(args, theme, renderContext({ ...context, lastComponent: first }));
		const collapsedOutput = collapsed?.render(80).join("\n");
		const expanded = edit?.renderCall?.(args, theme, renderContext({ ...context, expanded: true, lastComponent: first }));
		expect(collapsedOutput).not.toContain("-1 old");
		expect(expanded?.render(80).join("\n")).toContain("-1 old");

		const progress = renderToolResult(registered, "edit", {
			status: "post-processing",
			diff: "-1 old\n+1 new",
			replacements: 1,
			lsp: { status: "errors", errors: 2, warnings: 1 },
		}, {
			isPartial: true,
			content: [],
			width: 80,
			context: { args, cwd, expanded: false, lastComponent: undefined, state },
		});
		expect(progress).toBe("");
		expect(state.callComponent?.postProcess).toMatchObject({ lsp: { status: "errors", errors: 2 } });
	});
});

function rendererTest(
	name: string,
	test: (fixture: Awaited<ReturnType<typeof registerRenderers>>) => Promise<void> | void,
): void {
	it(name, async () => test(await registerRenderers()));
}

function registerRenderers() {
	const registered: RenderedTool[] = [];
	const nativeWrite = { renderCall: vi.fn(() => new Text("native write", 0, 0)) };
	registerToolRenderers({
		registerToolRenderer(resolve) {
			for (const name of ["ls", "find", "grep", "read", "write", "edit"]) {
				registered.push({ name, ...resolve(name, () => name === "write" ? nativeWrite : undefined) });
			}
		},
		registerMessageRenderer() {},
		registerEntryRenderer() {},
	});
	return { registered, nativeWrite };
}

type RenderedTool = { name: string } & ToolRenderers;
type RenderContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];

function renderContext(options: Partial<RenderContext> = {}): RenderContext {
	return {
		keyText, keyHint, toolCallId: "render-test", args: {}, cwd: editCardTemp.path, state: {}, lastComponent: undefined,
		invalidate() {}, argsComplete: true, executionStarted: true, expanded: false, isPartial: false,
		showImages: false, isError: false, durationMs: undefined, outputPad: 1, ...options,
	};
}

function renderToolResult(registered: RenderedTool[], name: string, details: unknown, options: {
	expanded?: boolean; isPartial?: boolean; args?: unknown; content?: AgentToolResult<unknown>["content"];
	context?: Partial<RenderContext>; width?: number;
} = {}): string {
	const context = renderContext({
		expanded: options.expanded ?? false, isPartial: options.isPartial ?? false,
		args: options.args, ...options.context,
	});
	const component = registered.find((tool) => tool.name === name)?.renderResult?.(
		{ content: options.content ?? [], details }, context, theme, context,
	);
	return stripTerminalSequences(component?.render(options.width ?? 120).join("\n") ?? "");
}
