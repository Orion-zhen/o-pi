import type { ModelInputModality } from "@earendil-works/pi-ai/providers/model-schema";

export type ModelCandidate = { id: string; api?: string; input?: ModelInputModality[] } & (
	| { type?: "chat"; contextWindow?: number }
	| { type: "image"; output?: ("text" | "image")[] }
	| { type: "classifier"; contextWindow?: number }
);

export interface ServiceConnectionCheck {
	status: "connected" | "catalog" | "auth-failed" | "invalid-address" | "network-error" | "timeout" | "server-error" | "rate-limited" | "unsupported" | "invalid-response" | "http-error";
	httpStatus: number | null;
	checkedAt: number;
	latencyMs: number;
}
