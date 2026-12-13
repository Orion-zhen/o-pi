import type { UsageSnapshot } from "../harness/models/usage/types.ts";

export type SessionTab = "tree" | "stats" | "telemetry";
export type ClientPanel =
	| { kind: "model"; query?: string; section?: "scoped-models" | "thinking" }
	| { kind: "tools" | "auth" | "import" | "help" }
	| { kind: "sessions" }
	| { kind: "settings"; category?: "mcp" }
	| { kind: "system"; text: string }
	| { kind: "lastReply"; text: string }
	| { kind: "usage"; value: UsageSnapshot | "aborted" };
