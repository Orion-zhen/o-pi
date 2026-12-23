import type { ModelInfo, SessionSnapshot } from "../protocol/session-snapshot.ts";

export const modelKey = ({ provider, id }: Pick<ModelInfo, "provider" | "id">) => `${provider}/${id}`;

export function modelIndex(models: readonly ModelInfo[]) {
	return new Map(models.map(model => [modelKey(model), model]));
}

type Catalog = Pick<SessionSnapshot, "models" | "scopedModels">;

export function modelCatalog({ models, scopedModels }: Catalog) {
	const available = modelIndex(models);
	const scoped = scopedModels.flatMap(id => available.get(id) ?? []);
	return { available, scoped };
}

export function sameModel(candidate: SessionSnapshot["model"] | SessionSnapshot["defaultModel"], model: ModelInfo) {
	return candidate?.provider === model.provider && candidate.id === model.id;
}

export type ScopeRow =
	| { id: string; index: number; model: ModelInfo | undefined }
	| { id: string; index: undefined; model: ModelInfo };

/** 管理列表保留不可用项和原始索引。快速切换只使用 modelCatalog 中可用的常用模型。 */
export function modelScope({ scopedModels: ids, models }: Catalog, view: "original" | ReturnType<typeof modelSearch>) {
	const available = modelIndex(models);
	const included = new Set(ids);
	let selected = ids.map((id, index) => ({ id, index, model: available.get(id) }));
	let remaining = models.filter(model => !included.has(modelKey(model)));
	if (view !== "original") {
		selected = selected.filter(({ id, model }) => view.matches(id, model));
		remaining = view.catalog(remaining);
	}
	const others = remaining.map(model => ({ id: modelKey(model), index: undefined, model }));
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
	const byRank = (a: ModelInfo, b: ModelInfo) => a.rank - b.rank;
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
