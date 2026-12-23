import { SessionManager } from "../../src/harness/session/history/manager.ts";
import { InteractionLifetime, InteractiveSession, type InteractionHandlers } from "../../src/host/interaction/interactive-session.ts";
import { SessionApprovalStore } from "../../src/harness/tools/approval/rules/store.ts";

export function openInteractiveSessionForTest(cwd: string, overrides: Partial<InteractionHandlers> = {}) {
	return InteractiveSession.open(SessionManager.create(cwd), {
		event: { type: "session_start", reason: "startup" },
		lifetime: new InteractionLifetime(() => {}), target: undefined, trust: new Map(), approvalStore: new SessionApprovalStore(),
	}, {
		ui: { notify() {}, async select() { return undefined; }, async input() { return undefined; } },
		auth: { notify() {}, connected() {}, async prompt() { return undefined; } },
		title: { changed() {} }, approval: async () => ({ kind: "denied" }),
		observeSubagent() { throw new Error("未预期的子代理调用"); },
		resourceWarnings() {}, attention() {}, changed() {}, editor() {},
		...overrides,
	});
}
