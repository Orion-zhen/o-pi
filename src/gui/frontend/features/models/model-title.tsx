import type { ModelInfo } from "../../../../protocol/session-snapshot.ts";

export function ModelTitle({ model, showLabel = true }: { model: ModelInfo; showLabel?: boolean }) {
	return <span className="model-title"><span>{model.name}</span>{showLabel && model.label && <span className="model-title-note">{model.label}</span>}</span>;
}
