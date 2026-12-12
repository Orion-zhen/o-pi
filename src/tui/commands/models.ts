import { fuzzyFilter } from "@earendil-works/pi-tui";
import { modelKey } from "../../gui/frontend/features/models/model-catalog.ts";
import type { GuiModel, GuiSnapshot } from "../../gui/shared/protocol/state.ts";
import { line } from "../ui/theme.ts";

export function matchModel(models: readonly GuiModel[], query: string) {
	const named = models.filter(model => model.id === query);
	return models.find(model => modelKey(model) === query) ?? (named.length === 1 ? named[0] : undefined);
}

export function modelSuggestions(snapshot: GuiSnapshot, prefix: string) {
	const items = fuzzyFilter(snapshot.models, prefix, model => [model.id, model.provider, model.name, model.label].join(" "),
		model => (model.rank ?? 0) * 5);
	return items.map(model => ({
		value: modelKey(model), label: line(model.id), description: line([model.provider, model.label].filter(Boolean).join(" · ")),
	}));
}

export function modelCatalog({ models, scopedModels }: GuiSnapshot) {
	const available = new Map(models.map(model => [modelKey(model), model]));
	const scoped = scopedModels.map(id => available.get(id)).filter(model => model !== undefined);
	return { available, scoped };
}

export function cycleModel(snapshot: GuiSnapshot, direction: number) {
	const { scoped } = modelCatalog(snapshot);
	const models = scoped.length ? scoped : snapshot.models;
	const current = snapshot.model;
	const index = models.findIndex(model => current && modelKey(model) === modelKey(current));
	if (index < 0) return direction > 0 ? models[0] : models.at(-1);
	return models.length > 1 ? models[(index + direction + models.length) % models.length] : undefined;
}

export function cycleThinking(snapshot: GuiSnapshot | null) {
	const levels = snapshot?.model?.thinking.levels;
	if (!levels || levels.length < 2) return;
	const index = levels.findIndex(level => level === snapshot.thinking);
	return levels[(index + 1) % levels.length];
}
