import type { ModelType } from "@earendil-works/pi-ai";
import type { ModelDefinition, ProviderConfig } from "../../../../../harness/models/config/schema.ts";
import { modelKey } from "../../../../../harness/models/model.ts";
import type { SdkProtocols } from "../../../../../protocol/config/model-services.ts";

export const modelLabels = { chat: "聊天", image: "图片", classifier: "分类" } satisfies Record<ModelType, string>;

// 表单的数字字段允许编辑中间态，保存前按模型类型校验。
type Chat = Extract<ModelDefinition, { type?: "chat" }>;
type Classifier = Extract<ModelDefinition, { type: "classifier" }>;
export type DraftChat = Omit<Chat, "contextWindow" | "maxTokens"> & { contextWindow?: number | string; maxTokens?: number | string };
export type DraftDefinition = DraftChat | Extract<ModelDefinition, { type: "image" }>
	| (Omit<Classifier, "contextWindow"> & { contextWindow?: number | string });
export type DraftProvider = Omit<ProviderConfig, "models"> & { models?: DraftDefinition[] };

export function inheritedProtocol(provider: DraftProvider, sdk: SdkProtocols | undefined, id: string, type: ModelType) {
	if (type === "chat" && provider.api) return { api: provider.api, label: "继承服务" };
	const api = sdk?.apis[modelKey({ type, id })] ?? (type === "chat" ? sdk?.chat : undefined);
	if (api) return { api, label: type === "chat" ? "继承 SDK" : "继承 SDK 同名模型" };
}

const chatFields = ["reasoning", "maxTokens", "thinkingLevelMap", "defaultThinkingLevel", "promptCache", "samplingParams", "samplingParamsByThinkingLevel", "dropParams"] as const;

/** 按字段应用转换，保留没有修改的 JSONC 注释和扩展字段。 */
export function modelTypePatch(current: DraftDefinition, next: DraftDefinition) {
	const changes: Record<string, unknown> = { type: next.type, api: next.api, compat: undefined };
	if (current.type === "image") changes.output = undefined;
	if (!current.type || current.type === "chat") {
		for (const field of chatFields) changes[field] = undefined;
	}
	if (next.type === "image") {
		changes.contextWindow = undefined;
		changes.output = next.output;
	} else if (next.contextWindow !== undefined) changes.contextWindow = next.contextWindow;
	if (!current.input) changes.input = next.input;
	return Object.entries(changes).filter(([field, value]) => value !== undefined || Object.hasOwn(current, field));
}
