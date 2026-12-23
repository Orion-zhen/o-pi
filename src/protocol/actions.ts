import { arr, bool, lit, nul, obj, oneOf, opt, union, type Static } from "@earendil-works/pi-schema";
import { sessionActions, type SessionInterrupt, type UsageResetResult } from "./session-actions.ts";
import { configEdit, moduleConfigId, requestId, short, text } from "./schema.ts";

const reportKind = oneOf(["sessionStats", "telemetry"]);
export type ReportKind = Static<typeof reportKind>;
export const observation = { visible: bool(), report: opt(reportKind) };
const navigationId = opt(requestId);
const globalActions = [
	obj({ action: lit("sessions"), force: opt(lit(true)) }),
	obj({ action: lit("cancelSessionSearch"), id: requestId }),
	obj({ action: lit("removeWorkspace"), path: short }),
	obj({ action: lit("openSession"), path: short, navigationId }),
	obj({ action: lit("openSession"), id: short, navigationId }),
	obj({ action: lit("observe"), ...observation }),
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
] as const;
export type GlobalAction = Static<typeof globalActions[number]>;
export type SaveSubagentProfileAction = Extract<GlobalAction, { action: "saveSubagentProfile" }>;

const workspaceAction = obj({ action: lit("workspace"), path: short, navigationId });
export type WorkspaceAction = Static<typeof workspaceAction>;

const dialog = obj({ action: lit("dialog"), id: short, token: opt(short), value: union([text, nul()]) });
export type DialogResponse = Omit<Static<typeof dialog>, "action">;

const clearNotices = obj({ action: lit("clearNotices"), ids: arr(short, { maxItems: 100, uniqueItems: true }) });
export type SessionControlAction = SessionInterrupt | Static<typeof clearNotices>;

/** 客户端操作参数，目标会话由请求外层明确指定。 */
export const actionSchema = union([
	...globalActions,
	workspaceAction,
	...sessionActions,
	dialog,
	clearNotices,
	obj({ action: lit("new") }),
	obj({ action: lit("fork"), entryId: short }),
	obj({ action: lit("restoreSession"), path: short }),
	obj({ action: lit("import"), content: text }),
	obj({ action: lit("import"), path: short }),
]);
export type ClientAction = Static<typeof actionSchema>;
export type { UsageResetResult };
interface ActionResults { consumeCodexCredit: UsageResetResult }
export type VoidAction = Exclude<ClientAction, { action: keyof ActionResults }>;
export type ClientActionResult<A extends ClientAction = ClientAction> = A extends { action: infer K extends keyof ActionResults } ? ActionResults[K] : void;
