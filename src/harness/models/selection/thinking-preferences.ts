import { modelsAreEqual, type Api, type Model, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { isRecord } from "../../platform/record.ts";
import type { WorkspaceSession } from "../../session/workspace-session.ts";

const PREFERENCE = "thinking-level-preference";

export class ThinkingLevelPreferences {
	private activeModel: Model<Api> | undefined;
	private readonly levels = new Map<string, ModelThinkingLevel>();

	constructor(private readonly session: Pick<WorkspaceSession, "appendEntry" | "thinkingLevel" | "setThinkingLevel">) {}

	restore(branch: readonly { type: string; customType?: string; data?: unknown }[], model: Model<Api> | undefined) {
		this.levels.clear();
		for (const { type, customType, data } of branch) {
			if (type !== "custom" || customType !== PREFERENCE || !isRecord(data)) continue;
			const { provider, modelId, level } = data;
			if (typeof provider !== "string" || !provider || typeof modelId !== "string" || !modelId) continue;
			const saved = MODEL_THINKING_LEVELS.find(value => value === level);
			if (saved) this.levels.set(`${provider}/${modelId}`, saved);
		}
		this.selectModel(model);
	}

	selectModel(model: Model<Api> | undefined) {
		this.activeModel = model;
		if (!model) return;
		const saved = this.levels.get(`${model.provider}/${model.id}`);
		if (saved && saved !== this.session.thinkingLevel) this.session.setThinkingLevel(saved);
		this.selectLevel(this.session.thinkingLevel, model);
	}

	selectLevel(level: ModelThinkingLevel, model: Model<Api> | undefined) {
		// 切换模型时先应用默认等级，等新模型激活后才记录实际等级。
		if (!model || !modelsAreEqual(this.activeModel, model)) return;
		const key = `${model.provider}/${model.id}`;
		if (this.levels.get(key) === level) return;
		this.levels.set(key, level);
		this.session.appendEntry(PREFERENCE, { provider: model.provider, modelId: model.id, level });
	}
}
