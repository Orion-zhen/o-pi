import { openWorkspaceSession } from "../../src/harness/runtime/open-session.ts";
import { parseArgs } from "../../src/harness/runtime/args.ts";
import { SessionApprovalStore } from "../../src/harness/approval/rules/store.ts";
import type { SessionManager } from "../../src/harness/session/manager.ts";

export type TestSession = Awaited<ReturnType<typeof openWorkspaceSession>>;

export async function openTestSession(manager: SessionManager, args: string[] = []) {
	const ui = { notify() {}, async select() { return undefined; }, async input() { return undefined; } };
	const runtime = await openWorkspaceSession(manager, {
		event: { type: "session_start", reason: "startup" }, signal: new AbortController().signal,
		startup: parseArgs(args), remote: undefined, cachedScope: undefined, title: {},
		selectTrust: async () => "仅本次信任", trust: new Map(), onModels() {},
		mcp: { ui, changed() {}, openUrl() {}, openConfig() {} },
		presentation: { ui, approval: undefined, store: new SessionApprovalStore(), observeSubagent() { return { event() {}, close() {} }; } },
	});
	try { await runtime.session.start(); }
	catch (err) { await runtime.dispose(); throw err; }
	return runtime;
}
