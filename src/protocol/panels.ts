import type { UsageSnapshot } from "../harness/models/usage/types.ts";

export type ClientPanel =
	| { kind: "system"; text: string }
	| { kind: "usage"; value: UsageSnapshot | "aborted" };
