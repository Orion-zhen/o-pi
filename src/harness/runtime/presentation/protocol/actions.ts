import { arr, bool, lit, nul, opt, union, type Static } from "@earendil-works/pi-schema";
import { configEdit, sessionOperations, type UsageResetResult } from "../../interactive/actions.ts";
import { moduleConfigId, object, requestId, short, text } from "./schema.ts";

const navigationId = opt(requestId);

/** 客户端操作参数，目标会话由请求外层明确指定。 */
export const actionSchema = union([
	...sessionOperations,
	object({ action: lit("new") }),
	object({ action: lit("sessions"), all: bool() }),
	object({ action: lit("cancelSessionSearch"), id: requestId }),
	object({ action: lit("workspace"), path: short, navigationId }),
	object({ action: lit("removeWorkspace"), path: short }),
	object({ action: lit("openSession"), path: short, navigationId }),
	object({ action: lit("openSession"), id: short, navigationId }),
	object({ action: lit("observe"), visible: bool() }),
	object({ action: lit("renameSession"), path: short, name: short }),
	object({ action: lit("autoTitleSession"), path: short }),
	object({ action: lit("deleteSession"), path: short }),
	object({ action: lit("fork"), entryId: short }),
	object({ action: lit("restoreSession"), path: short }),
	object({ action: lit("import"), content: text }),
	object({ action: lit("dialog"), id: short, token: opt(short), value: union([text, nul()]) }),
	object({ action: lit("clearNotices"), ids: arr(short, { maxItems: 100, uniqueItems: true }) }),
	object({ action: lit("removeStorage"), ids: arr(short, { minItems: 1, maxItems: 1000, uniqueItems: true }) }),
	object({ action: lit("saveMcpConfig"), ...configEdit }),
	object({ action: lit("saveSshConfig"), ...configEdit }),
	object({ action: lit("saveModelServices"), ...configEdit }),
	object({ action: lit("saveModuleConfig"), id: moduleConfigId, ...configEdit }),
	object({ action: lit("saveGuiConfig"), ...configEdit }),
]);
export type ClientAction = Static<typeof actionSchema>;
export type DialogResponse = Omit<Extract<ClientAction, { action: "dialog" }>, "action">;
export type GlobalAction = Extract<ClientAction, { action:
	| "observe" | "cancelSessionSearch" | "removeStorage" | "saveMcpConfig" | "saveSshConfig" | "saveModelServices" | "saveModuleConfig"
	| "saveGuiConfig" | "sessions" | "openSession" | "deleteSession" | "removeWorkspace" | "renameSession" | "autoTitleSession"
}>;
export type WorkspaceAction = Extract<ClientAction, { action: "workspace" }>;
export type SessionControlAction = Extract<ClientAction, { action: "clearNotices" | "abort" | "cancelLogin" }>;
export type { UsageResetResult };
export type ClientActionResult<A extends ClientAction = ClientAction> = A extends { action: "consumeCodexCredit" } ? UsageResetResult : void;
