import type { GuiModel } from "../../../shared/protocol/state.ts";

export function ModelTitle({ model, showLabel = true }: { model: GuiModel; showLabel?: boolean }) {
	return <span className="model-title"><span>{model.name}</span>{showLabel && model.label && <span className="model-title-note">{model.label}</span>}</span>;
}
