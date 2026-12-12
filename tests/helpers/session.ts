import { UsageService } from "../../src/harness/models/usage/service.ts";
import { openWorkspaceSession } from "../../src/harness/runtime/open-session.ts";
import { SessionApprovalStore } from "../../src/harness/tools/approval/rules/store.ts";
import type { SessionManager } from "../../src/harness/session/history/manager.ts";

export type TestSession = Awaited<ReturnType<typeof openWorkspaceSession>>;

export async function openTestSession(manager: SessionManager, kind: "interactive" | "subagent" = "interactive") {
	const ui = { notify() {}, async select() { return undefined; }, async input() { return undefined; } };
	const runtime = await openWorkspaceSession(manager, {
		event: { type: "session_start", reason: "startup" }, signal: new AbortController().signal,
		remote: undefined, cachedScope: undefined,
		selectTrust: async () => "仅本次信任", trust: new Map(), onModels() {},
		mcp: { changed() {}, openUrl() {}, openConfig() {} },
		host: kind === "subagent" ? { kind, ui, parentApproval: undefined, tools: [], selection: {} } : {
			kind, ui, title: {}, usageService: new UsageService(), resourceWarnings() {}, attention() {}, usage() {},
			approval: undefined, store: new SessionApprovalStore(), observeSubagent() { return { event() {}, close() {} }; } },
	});
	try { await runtime.session.start(); }
	catch (err) { await runtime.dispose(); throw err; }
	return runtime;
}
