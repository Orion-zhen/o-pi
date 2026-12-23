import { lit, obj, str, union, type Static } from "@earendil-works/pi-schema";

const text = str({ pattern: "\\S" });
export const navigationSummary = union([
	obj({ kind: lit("none") }),
	obj({ kind: lit("default") }),
	obj({ kind: lit("append"), text }),
	obj({ kind: lit("replace"), text }),
]);
export type NavigationSummary = Static<typeof navigationSummary>;
