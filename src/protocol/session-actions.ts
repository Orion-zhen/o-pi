import { arr, bool, int, lit, nul, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { ModelThinkingLevelSchema } from "@earendil-works/pi-ai/providers/model-schema";
import { INLINE_IMAGE_TYPES } from "../harness/platform/media/image/types.ts";
import { CODEX_SPEEDS } from "../harness/models/codex-speed/types.ts";
import type { UsageResetOutcome } from "../harness/models/usage/types.ts";
import { TOOL_PRESETS } from "../harness/tools/defaults/types.ts";
import { CACHE_WARMING_MODES } from "../harness/models/requests/cache-warming-mode.ts";
import { short, text, configEdit } from "./schema.ts";

const queueMode = oneOf(["one-at-a-time", "all"]);
const tokenCount = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const image = obj({
	data: text,
	mimeType: oneOf(INLINE_IMAGE_TYPES),
	imageCount: opt(int({ minimum: 1 })),
});

// 这些操作会修改同一份会话状态，执行期间独占写入权。
const sessionMutations = [
	obj({ action: lit("reload") }),
	obj({ action: lit("persistTools") }),
	obj({ action: lit("persistModels") }),
	obj({ action: lit("persistDefaultModel") }),
	obj({ action: lit("navigate"), entryId: short, summarize: bool(), customInstructions: opt(text), replaceInstructions: opt(bool()) }),
	obj({ action: lit("label"), entryId: short, label: short }),
	obj({ action: lit("rename"), name: short }),
	obj({ action: lit("model"), provider: short, id: short }),
	obj({ action: lit("codexSpeed"), speed: oneOf(CODEX_SPEEDS) }),
	obj({
		action: lit("thinking"),
		level: ModelThinkingLevelSchema,
	}),
	obj({ action: lit("scopeModels"), models: arr(short, { maxItems: 1000, uniqueItems: true }) }),
	obj({
		action: lit("settings"),
		changes: obj({
			steering_mode: opt(queueMode),
			follow_up_mode: opt(queueMode),
			cache_warming: opt(oneOf(CACHE_WARMING_MODES)),
			"images.auto_resize": opt(bool()),
			"images.block_images": opt(bool()),
			"compaction.enabled": opt(bool()),
			"compaction.model": opt(union([str({ pattern: "^[^/\\s]+/[^\\s]+$" }), nul()])),
			"compaction.thinking_level": opt(union([ModelThinkingLevelSchema, nul()])),
			"compaction.reserve_tokens": opt(tokenCount),
			"compaction.keep_recent_tokens": opt(tokenCount),
		}),
	}),
	obj({ action: lit("tool"), name: short, enabled: bool() }),
	obj({ action: lit("toolPreset"), preset: oneOf(TOOL_PRESETS) }),
	obj({ action: lit("mcpServers"), names: arr(short, { minItems: 1, maxItems: 1000, uniqueItems: true }), enabled: bool() }),
	obj({ action: lit("saveSettingsFile"), ...configEdit }),
] as const;
export type SessionMutation = Static<typeof sessionMutations[number]>;

const sessionInterrupts = [
	obj({ action: lit("pause") }),
	obj({ action: lit("abort") }),
	obj({ action: lit("cancelLogin") }),
] as const;
export type SessionInterrupt = Static<typeof sessionInterrupts[number]>;

/** 交互会话接受的操作。连接、客户端导航和界面状态由各端自行处理。 */
export const sessionActions = [
	obj({
		action: lit("prompt"),
		text,
		images: arr(image),
		files: arr(obj({ name: short, text })),
		behavior: oneOf(["steer", "followUp"]),
	}),
	...sessionInterrupts,
	obj({ action: lit("resume") }),
	obj({ action: lit("clearQueue"), restore: opt(bool()) }),
	obj({ action: lit("refreshModelCatalog") }),
	obj({
		action: lit("view"),
		view: lit("usage"),
		refresh: opt(bool()),
	}),
	obj({ action: lit("view"), view: lit("system") }),
	obj({
		action: lit("consumeCodexCredit"),
		creditId: str({ minLength: 1, maxLength: 4096 }),
		requestId: str({ minLength: 1, maxLength: 128 }),
	}),
	obj({ action: lit("export"), format: oneOf(["jsonl", "html"]) }),
	obj({ action: lit("compact"), instructions: short }),
	obj({
		action: lit("login"),
		provider: short,
		type: oneOf(["api_key", "oauth"]),
	}),
	obj({ action: lit("logout"), provider: short }),
	...sessionMutations,
] as const;
export type SessionAction = Static<typeof sessionActions[number]>;
export type PromptInput = Extract<SessionAction, { action: "prompt" }>;
export interface UsageResetResult {
	outcome: UsageResetOutcome;
	refreshed: boolean;
}
