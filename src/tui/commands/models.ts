import { fuzzyFilter } from "@earendil-works/pi-tui";
import { modelCatalog, modelKey } from "../../harness/runtime/presentation/model-catalog.ts";
import type { SessionSnapshot } from "../../harness/runtime/presentation/protocol/state.ts";
import { line } from "../ui/theme.ts";

export function modelSuggestions(snapshot: SessionSnapshot, prefix: string) {
	const items = fuzzyFilter(snapshot.models, prefix, model => [model.id, model.provider, model.name, model.label].join(" "),
		model => (model.rank ?? 0) * 5);
	return items.map(model => ({
		value: modelKey(model), label: line(model.id), description: line([model.provider, model.label].filter(Boolean).join(" · ")),
	}));
}

export function cycleModel(snapshot: SessionSnapshot, direction: number) {
	const { scoped } = modelCatalog(snapshot);
	const models = scoped.length ? scoped : snapshot.models;
	const current = snapshot.model;
	const index = models.findIndex(model => current && modelKey(model) === modelKey(current));
	if (index < 0) return direction > 0 ? models[0] : models.at(-1);
	return models.length > 1 ? models[(index + direction + models.length) % models.length] : undefined;
}

export function cycleThinking(snapshot: SessionSnapshot | null) {
	const levels = snapshot?.model?.thinking.levels;
	if (!levels || levels.length < 2) return;
	const index = levels.findIndex(level => level === snapshot.thinking);
	return levels[(index + 1) % levels.length];
}
