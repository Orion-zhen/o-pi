import type { ModelType } from "@earendil-works/pi-ai";
import type { ModelCandidate, ServiceConnectionCheck } from "../../harness/models/discovery/model-candidates.ts";

export interface SdkProtocols {
	chat?: string;
	apis: Record<string, string>;
}

export type SessionProtocols = Record<string, SdkProtocols & { gateway?: string }>;

export interface ModelServicesDocument {
	path: string;
	content: string | null;
	schema: object;
	apis: Record<ModelType, string[]>;
	sdk: Record<string, SdkProtocols>;
}
export type ModelServiceConnection = ServiceConnectionCheck | { status: "unavailable" | "unconfigured" };

export interface ModelServiceCatalog {
	candidates: ModelCandidate[];
	connection: ModelServiceConnection;
	reloadRequired: boolean;
}
