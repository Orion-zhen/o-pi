export interface ModelCandidate {
	id: string;
	contextWindow?: number;
	input?: ("text" | "image")[];
}

export interface ServiceConnectionCheck {
	status: "connected" | "catalog" | "auth-failed" | "invalid-address" | "network-error" | "timeout" | "server-error" | "rate-limited" | "unsupported" | "invalid-response" | "http-error";
	httpStatus: number | null;
	checkedAt: number;
	latencyMs: number;
}
