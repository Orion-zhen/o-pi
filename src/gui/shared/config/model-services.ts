import type { ModelCandidate, ServiceConnectionCheck } from "../../../harness/models/discovery/model-candidates.ts";

export interface ModelServicesDocument {
	path: string;
	content: string | null;
	schema: object;
	apis: string[];
}
export type ModelServiceConnection = ServiceConnectionCheck | { status: "unavailable" | "unconfigured" };

export interface ModelServiceCatalog {
	candidates: ModelCandidate[];
	connection: ModelServiceConnection;
	changes: "none" | "models" | "connection";
}
