import { isDeepStrictEqual } from "node:util";
import pLimit from "p-limit";
import type { WorkspaceModels } from "../../../harness/model-services/workspace-models.ts";
import type { ModelsConfig } from "../../../harness/model-services/schema.ts";
import { parseModelsDocument } from "../../../harness/model-services/document.ts";
import { sameServiceConnection } from "../../../harness/model-services/service-connection.ts";
import type { ModelServiceCatalog } from "../../shared/config/model-services.ts";
import { readModelServices } from "../config/model-services.ts";
import { fetchModelCandidates } from "../../../harness/model-services/fetch-candidates.ts";

async function readCatalog(models: WorkspaceModels, loaded: ModelsConfig | undefined, id: string, signal: AbortSignal): Promise<ModelServiceCatalog> {
	const document = await readModelServices();
	const saved = document.content ? parseModelsDocument(document.content).providers[id] : undefined;
	const config = loaded?.providers[id];
	const changes = !sameServiceConnection(config, saved) ? "connection"
		: isDeepStrictEqual(config, saved) ? "none" : "models";
	if (!config) {
		return { changes, candidates: [], connection: { status: "unavailable" } };
	}
	if (!models.hasConfiguredAuth(id)) {
		return { changes, candidates: [], connection: { status: "unconfigured" } };
	}
	return { changes, ...await fetchModelCandidates(models, id, config, signal) };
}

/** 会话重载使排队中和进行中的检测失效，所有客户端共用并发上限。 */
export class GuiModelServices {
	private loaded: ModelsConfig | undefined;
	private controller = new AbortController();
	private readonly requests = pLimit({ concurrency: 3, rejectOnClear: true });
	revision = 0;

	bind(config: ModelsConfig | undefined): void {
		this.controller.abort();
		this.requests.clearQueue();
		this.controller = new AbortController();
		this.loaded = config;
		this.revision++;
	}

	read(models: WorkspaceModels, id: string, parentSignal: AbortSignal): Promise<ModelServiceCatalog> {
		const signal = AbortSignal.any([parentSignal, this.controller.signal]);
		const loaded = this.loaded;
		return this.requests(() => {
			signal.throwIfAborted();
			return readCatalog(models, loaded, id, signal);
		});
	}
}
