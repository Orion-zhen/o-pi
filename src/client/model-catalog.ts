import type { ModelInfo, SessionSnapshot } from "../protocol/session-snapshot.ts";

export const modelKey = ({ provider, id }: ModelInfo) => `${provider}/${id}`;

export function modelIndex(models: readonly ModelInfo[]) {
	return new Map(models.map(model => [modelKey(model), model]));
}

type Catalog = Pick<SessionSnapshot, "models" | "scopedModels">;

export function modelCatalog({ models, scopedModels }: Catalog) {
	const available = modelIndex(models);
	const scoped = scopedModels.map(id => available.get(id)).filter(model => model !== undefined);
	return { available, scoped };
}

export function sameModel(candidate: SessionSnapshot["model"] | SessionSnapshot["defaultModel"], model: ModelInfo) {
	return candidate?.provider === model.provider && candidate.id === model.id;
}

export type ScopeRow =
	| { id: string; index: number; model: ModelInfo | undefined }
	| { id: string; index: undefined; model: ModelInfo };

/** 管理列表保留不可用项和原始索引。快速切换只使用 modelCatalog 中可用的常用模型。 */
export function modelScope(snapshot: Catalog, query?: string) {
	const { scopedModels: ids, models } = snapshot;
	const available = modelIndex(models);
	const included = new Set(ids);
	const search = query === undefined ? undefined : modelSearch(query);
	const selected = ids.map((id, index) => ({ id, index, model: available.get(id) }))
		.filter(({ id, model }) => !search || search.matches(id, model));
	const remaining = models.filter(model => !included.has(modelKey(model)));
	const others = (search ? search.catalog(remaining) : remaining)
		.map(model => ({ id: modelKey(model), index: undefined, model }));
	function change(targets: string[], add: boolean) {
		const selection = new Set(targets);
		return [...(add ? included.union(selection) : included.difference(selection))];
	}
	function toggleProvider(id: string) {
		const provider = available.get(id)?.provider;
		if (!provider) return;
		const group = models.filter(model => model.provider === provider).map(modelKey);
		return change(group, !group.every(key => included.has(key)));
	}
	return { ids, selected, others, change, toggleProvider };
}

export function modelSearch(query: string) {
	const text = query.trim().toLowerCase();
	const terms = text.split(/\s+/);
	function relevance(key: string, model?: ModelInfo) {
		const fullId = key.toLowerCase();
		if (!text || fullId === text) return 0;
		const fields = [fullId];
		if (model) {
			const id = model.id.toLowerCase(), name = model.name.toLowerCase();
			if (id === text || name === text) return 1;
			fields.push(id, name);
			if (model.label) fields.push(model.label.toLowerCase());
		}
		if (!terms.every((term) => fields.some((field) => field.includes(term)))) return null;
		return terms.every((term) => fields.some((field) => field.startsWith(term))) ? 2 : 3;
	}
	const byRank = (a: ModelInfo, b: ModelInfo) => (a.rank ?? 0) - (b.rank ?? 0);
	return {
		matches: (key: string, model?: ModelInfo) => relevance(key, model) !== null,
		catalog(models: readonly ModelInfo[]): ModelInfo[] {
			if (!text) return [...models].sort((a, b) => a.provider.localeCompare(b.provider) || byRank(a, b));
			return models.flatMap((model) => {
				const score = relevance(modelKey(model), model);
				return score === null ? [] : [{ model, score }];
			}).sort((a, b) => a.score - b.score || byRank(a.model, b.model)).map(({ model }) => model);
		},
	};
}
