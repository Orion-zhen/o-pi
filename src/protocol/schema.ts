import { bool, int, nul, obj, oneOf, str, union, type Static } from "@earendil-works/pi-schema";
import { moduleConfigIds } from "./config/modules.ts";

export const short = str({ maxLength: 4096 });
export const moduleConfigId = oneOf(moduleConfigIds);
export const text = str();
export const configEdit = { original: union([text, nul()]), content: text };
export const sessionId = str({ minLength: 1, maxLength: 4096 });
export const requestId = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
export const attentionSchema = obj({ focused: bool(), destination: union([short, nul()]) });
export type ClientAttention = Static<typeof attentionSchema>;
