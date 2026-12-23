import { arr, lit, nul, obj, oneOf, opt, union, type Static } from "@earendil-works/pi-schema";
import { sessionActions, type UsageResetResult } from "./session-actions.ts";
import { configEdit, moduleConfigId, requestId, sessionId, short, text } from "./schema.ts";

const reportKind = oneOf(["sessionStats", "telemetry"]);
export type ReportKind = Static<typeof reportKind>;
export const visibleObservation = { visible: lit(true), report: opt(reportKind) };
const navigationId = opt(requestId);
const workspace = obj({ action: lit("workspace"), path: short, navigationId });
const globalActions = union([
	workspace,
	obj({ action: lit("sessions"), force: opt(lit(true)) }),
	obj({ action: lit("cancelSessionSearch"), id: requestId }),
	obj({ action: lit("removeWorkspace"), path: short }),
	obj({ action: lit("openSession"), path: short, navigationId }),
	obj({ action: lit("openSession"), id: sessionId, navigationId }),
	obj({ action: lit("observe"), visible: lit(false) }),
	obj({ action: lit("observe"), ...visibleObservation }),
	obj({ action: lit("renameSession"), path: short, name: short }),
	obj({ action: lit("autoTitleSession"), path: short }),
	obj({ action: lit("deleteSession"), path: short }),
	obj({ action: lit("removeStorage"), ids: arr(short, { minItems: 1, maxItems: 1000, uniqueItems: true }) }),
	obj({ action: lit("saveMcpConfig"), ...configEdit }),
	obj({ action: lit("saveSshConfig"), ...configEdit }),
	obj({ action: lit("saveSubagentProfile"), source: lit("pi"), file: short, original: nul(), content: text }),
	obj({ action: lit("saveSubagentProfile"), source: oneOf(["pi", "agents"]), file: short, original: text, content: union([text, nul()]) }),
	obj({ action: lit("saveModelServices"), ...configEdit }),
	obj({ action: lit("saveModuleConfig"), id: moduleConfigId, ...configEdit }),
	obj({ action: lit("saveGuiConfig"), ...configEdit }),
]);
export type GlobalAction = Static<typeof globalActions>;
export type NavigationAction = Extract<GlobalAction, { action: "workspace" | "openSession" }>;
export type SaveSubagentProfileAction = Extract<GlobalAction, { action: "saveSubagentProfile" }>;

const dialog = obj({ action: lit("dialog"), id: short, token: opt(short), value: union([text, nul()]) });
export type DialogResponse = Omit<Static<typeof dialog>, "action">;
const clearNotices = obj({ action: lit("clearNotices"), ids: arr(short, { minItems: 1, maxItems: 100, uniqueItems: true }) });
export type ClearNoticesAction = Static<typeof clearNotices>;

const boundActions = union([
	workspace,
	...sessionActions,
	dialog,
	clearNotices,
	obj({ action: lit("new") }),
	obj({ action: lit("fork"), entryId: short }),
	obj({ action: lit("restoreSession"), path: short }),
	obj({ action: lit("import"), content: text }),
	obj({ action: lit("import"), path: short }),
]);
export type BoundAction = Static<typeof boundActions>;
export const actionRequest = union([
	obj({ sessionId: nul(), value: globalActions }),
	obj({ sessionId, value: boundActions }),
]);
export type ActionRequest = Static<typeof actionRequest>;
export type ClientAction = GlobalAction | BoundAction;
export type { UsageResetResult };
type CreditAction = Extract<BoundAction, { action: "consumeCodexCredit" }>;
export type VoidAction = Exclude<ClientAction, CreditAction>;
export type ClientActionResult<A extends ClientAction = ClientAction> = A extends CreditAction ? UsageResetResult : void;
