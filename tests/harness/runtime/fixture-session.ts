import { Type } from "typebox";
import { openWorkspaceSession } from "../../../src/harness/runtime/open-session.ts";
import * as workspaceTools from "../../../src/harness/session/tools/execution.ts";
import { GuiDialogs } from "../../../src/gui/host/session/dialogs.ts";
import { SessionApprovalStore } from "../../../src/harness/tools/approval/rules/store.ts";
import { UsageService } from "../../../src/harness/models/usage/service.ts";
import { vi } from "vitest";
import type { SessionManager } from "../../../src/harness/session/history/manager.ts";

export async function openFixtureSession(manager: SessionManager, signal = new AbortController().signal, selectTrust = async () => "仅本次不信任") {
	const ui = new GuiDialogs(() => {}, () => 0, { get: () => "", set() {} }).context();
	const runtime = await openWorkspaceSession(manager, { trust: new Map(), selectTrust, remote: undefined, signal,
		event: { type: "session_start", reason: "startup" }, cachedScope: undefined, title: {},
		mcp: { ui, changed() {}, openConfig() {}, openUrl() {} },
		presentation: { ui, approval: async () => ({ kind: "denied" }), store: new SessionApprovalStore(),
			observeSubagent: () => { throw new Error("未预期的子代理调用"); } },
		sessionPresentation: { usageService: new UsageService(), resourceWarnings() {}, attention() {}, usage() {} }, onModels(_config, error) { if (error) throw new Error(error); },
	});
	await runtime.session.start();
	return runtime;
}
const probes = ["probe", "extra"].map(name => ({ name, label: name, description: name, parameters: Type.Object({ value: Type.String() }),
	promptGuidelines: [`Use ${name} only for its declared purpose.`], async execute() { return { content: [{ type: "text" as const, text: "ok" }], details: {} }; } }));

export function bindProbeTools() {
	// 只有阶段 1 的固定请求需要这两个探针。会话、工具选择和执行均使用正式路径。
	const bind = workspaceTools.bindWorkspaceExecution;
	vi.spyOn(workspaceTools, "bindWorkspaceExecution").mockImplementation((...args) => {
		const tools = bind(...args);
		for (const definition of probes) tools.catalog.set(definition.name, { definition, executor: definition,
			sourceInfo: { path: "fixture", source: "inline", scope: "temporary", origin: "top-level" } });
		return tools;
	});
}
