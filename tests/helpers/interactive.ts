import { startApplication } from "../../src/harness/runtime/application.ts";
import { InteractionLifetime, InteractiveSession, type InteractivePresentation } from "../../src/harness/runtime/interactive/session.ts";
import { SessionApprovalStore } from "../../src/harness/tools/approval/rules/store.ts";

export function openInteractiveSessionForTest(cwd: string, overrides: Partial<InteractivePresentation> = {}) {
	const lifetime = new InteractionLifetime(() => {});
	return startApplication({ cwd }, lifetime.signal, (manager, takeRemote) => InteractiveSession.open(manager, {
		event: { type: "session_start", reason: "startup" },
		lifetime, takeRemote, trust: new Map(), approvalStore: new SessionApprovalStore(),
	}, {
		ui: { notify() {}, async select() { return undefined; }, async input() { return undefined; } },
		auth: { notify() {}, connected() {}, async prompt() { return undefined; } },
		title: {}, approval: async () => ({ kind: "denied" }),
		observeSubagent() { throw new Error("未预期的子代理调用"); },
		resourceWarnings() {}, attention() {}, usage() {}, onModels() {},
		changed() {}, show() {}, editor() {}, async export() {},
		...overrides,
	}));
}
