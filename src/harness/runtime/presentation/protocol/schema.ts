import { bool, int, nul, obj, oneOf, str, union, type Static } from "@earendil-works/pi-schema";
import { short } from "../../interactive/actions.ts";
import { moduleConfigIds } from "../config/modules.ts";

export { obj as object, short };
export const moduleConfigId = oneOf(moduleConfigIds);
export const text = str();
export const requestId = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
export const attentionSchema = obj({ focused: bool(), destination: union([short, nul()]) });
export type ClientAttention = Static<typeof attentionSchema>;
