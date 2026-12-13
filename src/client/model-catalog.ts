import type { ModelInfo, SessionSnapshot } from "../protocol/session-snapshot.ts";

export const modelKey = ({ provider, id }: ModelInfo) => `${provider}/${id}`;

export function modelIndex(models: readonly ModelInfo[]) {
	return new Map(models.map(model => [modelKey(model), model]));
}

export function modelCatalog({ models, scopedModels }: SessionSnapshot) {
	const available = modelIndex(models);
	const scoped = scopedModels.map(id => available.get(id)).filter(model => model !== undefined);
	return { available, scoped };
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
