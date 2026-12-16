import { managerWorkspace } from "../../src/harness/session/history/location.ts";
import { remoteLocation } from "../../src/harness/workspace/remote/connections/target.ts";
import { withInitialSession } from "../../src/host/startup.ts";
import { InteractionLifetime, InteractiveSession, type InteractionHandlers } from "../../src/host/interaction/interactive-session.ts";
import { SessionApprovalStore } from "../../src/harness/tools/approval/rules/store.ts";

export function openInteractiveSessionForTest(cwd: string, overrides: Partial<InteractionHandlers> = {}) {
	const lifetime = new InteractionLifetime(() => {});
	return withInitialSession(cwd, lifetime.signal, (manager, takeRemote) => InteractiveSession.open(manager, {
		event: { type: "session_start", reason: "startup" },
		lifetime, target: remoteLocation(managerWorkspace(manager)), takeRemote, trust: new Map(), approvalStore: new SessionApprovalStore(),
	}, {
		ui: { notify() {}, async select() { return undefined; }, async input() { return undefined; } },
		auth: { notify() {}, connected() {}, async prompt() { return undefined; } },
		title: { changed() {} }, approval: async () => ({ kind: "denied" }),
		observeSubagent() { throw new Error("未预期的子代理调用"); },
		resourceWarnings() {}, attention() {}, usage() {},
		changed() {}, system() {}, editor() {}, async export() {},
		...overrides,
	}));
}
