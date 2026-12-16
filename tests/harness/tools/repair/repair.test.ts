import assert from "node:assert/strict";
import { type JsonObject, validateToolArguments } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { describe, expect, it, vi } from "vitest";

import { createFileTools } from "../../../../src/harness/tools/files/register.ts";
import { localSession } from "../../../../src/harness/runtime/workspace-bindings/local.ts";
import { bindSubagent } from "../../../../src/harness/tools/subagent/register.ts";
import type { RepairObservation } from "../../../../src/harness/observability/telemetry/types.ts";
import { captureTools } from "../../../helpers/tools.ts";

function setup() {
	const prepared = vi.fn<(event: RepairObservation) => void>();
	const { registered, register } = captureTools<AgentTool>(prepared);
	const session = localSession({ sharedLsp: true });
	createFileTools(register, () => {}, session.openTools().files);
	bindSubagent(register, {
		pause: new AbortController().signal, resumeRun: () => undefined, deferRun() {},
		onApproval() {}, appendUsage() {}, loadout: { getAllTools: () => [], getActiveToolNames: () => [] },
	}, session.agentWorkspace, () => ({ event() {}, close() {} }), async () => ({ kind: "denied" }));
	function validated(name: string, rawArgs: JsonObject | string): unknown {
		const tool = registered.find(item => item.name === name);
		assert(tool?.prepareArguments, `Missing prepareArguments: ${name}`);
		const args = tool.prepareArguments(rawArgs) as JsonObject;
		return validateToolArguments(tool, { type: "toolCall", id: "1", name, arguments: args });
	}
	return { validated, prepared };
}

describe("注册工具的参数修复", () => {
	it("read 保留合法路径中的 @，只在修复单字符串调用时去掉前缀", () => {
		const { validated, prepared } = setup();
		expect(validated("read", { path: "@notes.md" })).toEqual({ path: "@notes.md" });
		expect(prepared).toHaveBeenCalledWith(expect.objectContaining({ status: "accepted" }));
		expect(validated("read", "@notes.md")).toEqual({ path: "notes.md" });
	});

	it("write 迁移 text 时保留正文和会话中的原始参数", () => {
		const { validated } = setup();
		const text = "# Notes\n\n- Draft\n";
		const raw = { path: "notes.md", text };
		expect(validated("write", raw)).toEqual({ path: "notes.md", content: text });
		expect(raw).toEqual({ path: "notes.md", text });
	});

	it("edit 从根字段或序列化的替换列表读取旧字段名", () => {
		const { validated } = setup();
		const change = { oldText: "- Draft\n", newText: "" };
		const expected = { path: "notes.md", edits: [{ old: "- Draft\n", new: "" }] };
		expect(validated("edit", { path: "notes.md", ...change })).toEqual(expected);
		expect(validated("edit", { path: "notes.md", edits: JSON.stringify([change]) })).toEqual(expected);
	});

	it("edit 缺少替换文本时由 SDK 拒绝，不把遗漏当作删除", () => {
		const { validated } = setup();
		expect(() => validated("edit", { path: "notes.md", edits: [{ oldText: "- Draft\n" }] }))
			.toThrow(/Validation failed for tool "edit"/);
	});

	it("subagent 接受单个任务，规范化工作目录并清除未声明字段", () => {
		const { validated } = setup();
		const task = { profile: "scout", task: "检查入口文件" };
		expect(validated("subagent", { ...task, cwd: "@src", description: "检查入口" })).toEqual({ ...task, cwd: "src" });
		expect(validated("subagent", { task: "检查入口文件" })).toEqual({ task: "检查入口文件" });
		expect(() => validated("subagent", { tasks: [task] })).toThrow(/Validation failed/);
	});

	it("find 拆分搜索目录，保留带空格的路径并报告搜索范围", () => {
		const { validated, prepared } = setup();
		const raw = { query: "schema", path: '@src "test fixtures"' };
		expect(validated("find", raw)).toEqual({ query: "schema", path: ["src", "test fixtures"] });
		expect(prepared).toHaveBeenCalledWith(expect.objectContaining({
			toolName: "find", status: "repaired", operations: expect.arrayContaining(["split_path_list"]),
			fanout: { field: "path", count: 2, separator: "whitespace" },
		}));
	});

	it("grep 最多展开 32 个搜索目录，超限时将整个路径交给 SDK", () => {
		const { validated } = setup();
		const paths = Array.from({ length: 32 }, (_, i) => `packages/pkg-${i}`);
		const query = "TODO";
		expect(validated("grep", { query, path: paths.join(" ") })).toEqual({ query, path: paths });
		const overLimit = [...paths, "tests"].join(" ");
		expect(validated("grep", { query, path: overLimit })).toEqual({ query, path: [overLimit] });
	});
});
