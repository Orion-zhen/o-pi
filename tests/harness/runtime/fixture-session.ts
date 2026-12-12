import { openWorkspaceSession } from "../../../src/harness/runtime/open-session.ts";
import { SessionApprovalStore } from "../../../src/harness/tools/approval/rules/store.ts";
import { UsageService } from "../../../src/harness/models/usage/service.ts";
import type { SessionManager } from "../../../src/harness/session/history/manager.ts";

export async function openFixtureSession(manager: SessionManager, signal = new AbortController().signal, selectTrust = async () => "仅本次不信任") {
	const ui = { notify() {}, async select() { return undefined; }, async input() { return undefined; } };
	const runtime = await openWorkspaceSession(manager, { trust: new Map(), selectTrust, remote: undefined, signal,
		event: { type: "session_start", reason: "startup" }, cachedScope: undefined,
		mcp: { changed() {}, openConfig() {}, openUrl() {} },
		host: { kind: "interactive", ui, title: {}, approval: async () => ({ kind: "denied" }), store: new SessionApprovalStore(),
			observeSubagent: () => { throw new Error("未预期的子代理调用"); },
			usageService: new UsageService(), resourceWarnings() {}, attention() {}, usage() {} }, onModels(_config, error) { if (error) throw new Error(error); },
	});
	await runtime.session.start();
	return runtime;
}
