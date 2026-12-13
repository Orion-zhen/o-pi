import { modelsAreEqual, type Api, type Model } from "@earendil-works/pi-ai";
import { matchPattern, type ModelDiagnostic } from "./reference.ts";

type Chat = Model<Api>;
export interface ResolvedScope {
	scopedModels: Chat[];
	diagnostics: ModelDiagnostic[];
}

/** 全局范围与会话范围从同一份可用模型快照解析，保留顺序和无匹配诊断。 */
export function resolveModelScope(patterns: readonly string[], models: readonly Chat[]): ResolvedScope {
	const scopedModels: Chat[] = [], diagnostics: ModelDiagnostic[] = [];
	for (const pattern of patterns) {
		const { matches, diagnostic } = matchPattern(pattern, models);
		if (diagnostic) diagnostics.push(diagnostic);
		for (const model of matches) if (!scopedModels.some(m => modelsAreEqual(m, model))) scopedModels.push(model);
	}
	return { scopedModels, diagnostics };
}
