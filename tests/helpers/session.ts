import { openWorkspaceSession } from "../../src/harness/runtime/open-session.ts";
import { SessionApprovalStore } from "../../src/harness/tools/approval/rules/store.ts";
import type { SessionManager } from "../../src/harness/session/history/manager.ts";

export type TestSession = Awaited<ReturnType<typeof openWorkspaceSession>>;

export async function openTestSession(manager: SessionManager, {
	kind = "interactive", signal = new AbortController().signal, select = async () => "仅本次信任",
}: { kind?: "interactive" | "subagent"; signal?: AbortSignal; select?: () => Promise<string> } = {}) {
	const ui = { notify() {}, select, async input() { return undefined; } };
	const runtime = await openWorkspaceSession(manager, {
		event: { type: "session_start", reason: "startup" }, signal,
		remote: undefined, cachedScope: undefined,
		trust: new Map(), onModels(_config, error) { if (error) throw new Error(error); },
		mcp: { changed() {}, openUrl() {} },
		host: kind === "subagent" ? { kind, ui, parentApproval: async () => ({ kind: "denied" }), tools: [], selection: {} } : {
			kind, ui, title: { changed() {} }, resourceWarnings() {}, attention() {},
			approval: async () => ({ kind: "denied" }), store: new SessionApprovalStore(), observeSubagent() { return { event() {}, close() {} }; } },
	});
	try { await runtime.session.start(); }
	catch (err) { await runtime.dispose(); throw err; }
	return runtime;
}
