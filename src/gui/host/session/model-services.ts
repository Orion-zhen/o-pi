import { isDeepStrictEqual } from "node:util";
import pLimit from "p-limit";
import type { WorkspaceModels } from "../../../harness/models/workspace-models.ts";
import type { ModelsConfig } from "../../../harness/models/config/schema.ts";
import { parseModelsDocument } from "../../../harness/models/config/document.ts";
import { defaultModelsPath, validateProviderConfig } from "../../../harness/models/config/loader.ts";
import { readConfigText } from "../../../harness/workspace/config/file.ts";
import type { CatalogQuery } from "../../shared/protocol/queries.ts";
import { catalogConfig, connectionKey } from "../../../harness/models/discovery/service-connection.ts";
import type { ModelServiceCatalog } from "../../shared/config/model-services.ts";
import { fetchModelCandidates } from "../../../harness/models/discovery/fetch-candidates.ts";

async function readCatalog(models: WorkspaceModels, loaded: ModelsConfig | undefined, { provider: id, draft }: CatalogQuery, signal: AbortSignal): Promise<ModelServiceCatalog> {
	const content = await readConfigText(defaultModelsPath());
	const saved = content ? parseModelsDocument(content).providers[id] : undefined;
	const current = loaded?.providers[id];
	const reloadRequired = !isDeepStrictEqual(saved, current);
	const provider = draft ?? saved;
	if (!provider) return { reloadRequired, candidates: [], connection: { status: "unavailable" } };

	const reuse = !draft && current && connectionKey(current) === connectionKey(provider);
	const config = reuse ? current : validateProviderConfig(id, catalogConfig(provider));
	const catalog = reuse ? models.collection : models.previewProvider(id, config);
	return { reloadRequired, ...await fetchModelCandidates(catalog, id, config.api, signal) };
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

	read(models: WorkspaceModels, query: CatalogQuery, parentSignal: AbortSignal): Promise<ModelServiceCatalog> {
		const signal = AbortSignal.any([parentSignal, this.controller.signal]);
		const loaded = this.loaded;
		return this.requests(() => {
			signal.throwIfAborted();
			return readCatalog(models, loaded, query, signal);
		});
	}
}
