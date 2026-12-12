import type { AssistantMessage, ModelThinkingLevel } from "@earendil-works/pi-ai";

interface ModelReference {
	provider: string;
	id: string;
}

export function formatModelReference(model: ModelReference | undefined): string | undefined {
	return model === undefined ? undefined : `${model.provider}/${model.id}`;
}

export interface SubagentResponseModel { model: string; thinkingLevel?: ModelThinkingLevel }

export function subagentResponseModel(message: AssistantMessage, previous?: SubagentResponseModel): SubagentResponseModel {
	const model = `${message.provider}/${message.model}`;
	const thinkingLevel = message.thinkingLevel ?? (previous?.model === model ? previous.thinkingLevel : undefined);
	return { model, ...(thinkingLevel && { thinkingLevel }) };
}
