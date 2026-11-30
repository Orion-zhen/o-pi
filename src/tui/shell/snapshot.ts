import { readFileSync } from "node:fs";
import type { UserMessage } from "@earendil-works/pi-ai";
import {
	parseFrontmatter, sessionEntryToContextMessages,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { needsToolSearch } from "../../harness/tool-loadout/search.ts";
import { commandSkills } from "../../harness/skill-context/loader.ts";
import type { ProjectSkillIndex } from "../../harness/skill-context/types.ts";
import { summarizeSessionUsage } from "../../harness/stats/usage.ts";
import { getCodexSpeed } from "../../harness/codex-speed/state.ts";
import type { TuiRunStatus, TuiSkillsSnapshot, TuiSnapshot, TuiToolsSnapshot } from "./types.ts";

/** 在会话和轮次事件中采集用量，避免每次重绘都遍历会话记录。 */
export function collectSessionState(ctx: ExtensionContext, status: TuiRunStatus) {
	const model = ctx.model;
	const context = ctx.getContextUsage();
	const response = model?.api === "pi-virtual" || model?.api === "pi-messages"
		? ctx.sessionManager.buildSessionProjection().messages
			.findLast((message) => message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted")
		: undefined;
	const routed = model?.api === "pi-virtual" && response?.role === "assistant" ? response : undefined;
	const billingModel = routed ? ctx.modelRegistry.find(routed.provider, routed.model) : model;
	return {
		cwd: ctx.cwd,
		status,
		codexSpeed: getCodexSpeed(model?.provider, ctx.sessionManager.getBranch()),
		...(model === undefined ? {} : {
			modelId: model.id,
			modelProvider: model.provider,
			modelReasoning: model.reasoning,
			usingSubscription: billingModel !== undefined && ctx.modelRegistry.isUsingOAuth(billingModel),
		}),
		...(routed === undefined ? {} : { routedModel: {
			provider: routed.provider, id: routed.model,
			...(routed.thinkingLevel === undefined ? {} : { thinkingLevel: routed.thinkingLevel }),
		} }),
		...(response?.role === "assistant" && response.responseModel !== undefined ? { responseModel: response.responseModel } : {}),
		...(context === undefined ? {} : { context }),
		...collectUsage(ctx),
	};
}

export function countAvailableProviders(ctx: ExtensionContext): number {
	return new Set(ctx.modelRegistry.getAvailable().map((model) => model.provider)).size;
}

/** 启用子集沿用注册顺序，避免 /tools 切换后列表抖动。 */
export function collectTools(pi: ExtensionAPI, session: ExtensionContext["sessionManager"]): TuiToolsSnapshot {
	const tools = pi.getAllTools();
	const allNames = tools.filter((tool) => tool.exposure !== "hidden").map((tool) => tool.name);
	const active = new Set(pi.getActiveTools());
	if (!needsToolSearch(tools, active, session)) active.delete("tool_search");
	return { allNames, activeNames: allNames.filter((name) => active.has(name)) };
}

/** SDK 在 session_start 之后继续发现技能。首页按当前命令计数，每个本机原件只读一次。 */
export function homeSkillSummary(pi: Pick<ExtensionAPI, "getCommands">, ctx: Pick<ExtensionContext, "isProjectTrusted">, project?: ProjectSkillIndex) {
	const invocable = new Map<string, boolean>();
	return (): TuiSkillsSnapshot | undefined => {
		const local = commandSkills(pi.getCommands());
		const skills = project?.select(local, ctx.isProjectTrusted()) ?? local;
		if (!skills.length) return undefined;
		const modelInvocable = skills.filter(skill => {
			if ("disableModelInvocation" in skill) return !skill.disableModelInvocation;
			const cached = invocable.get(skill.path);
			if (cached !== undefined) return cached;
			const allowed = isInvocableFile(skill.path);
			invocable.set(skill.path, allowed);
			return allowed;
		});
		return { totalCount: skills.length, modelInvocableCount: modelInvocable.length };
	};
}

function isInvocableFile(file: string): boolean {
	try {
		const { frontmatter } = parseFrontmatter(readFileSync(file, "utf8"));
		return typeof frontmatter.description === "string" && frontmatter.description.trim() !== "" && frontmatter["disable-model-invocation"] !== true;
	} catch {
		// 文件可能在 SDK 发现后被移走或改坏，仍计入已注册命令。
		return false;
	}
}

/** 历史补齐和消息时间戳必须使用同一条可见分支。 */
export function collectUserMessages(ctx: ExtensionContext): UserMessage[] {
	return ctx.sessionManager.buildContextEntries()
		.flatMap(sessionEntryToContextMessages)
		.filter((message): message is UserMessage => message.role === "user");
}

export function userMessageText(message: UserMessage): string {
	return typeof message.content === "string"
		? message.content
		: message.content.flatMap((content) => content.type === "text" ? [content.text] : []).join("");
}

function collectUsage(ctx: ExtensionContext): Pick<
	TuiSnapshot,
	"inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "latestCacheHitRate" | "totalCacheHitRate" | "costUsd" | "costFromProvider"
> {
	const { usage, cache } = summarizeSessionUsage(ctx.sessionManager.getEntries());
	const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd, costFromProvider } = usage;
	const { latestHitRate: latestCacheHitRate, totalHitRate: totalCacheHitRate } = cache;
	return {
		...(inputTokens > 0 ? { inputTokens } : {}),
		...(outputTokens > 0 ? { outputTokens } : {}),
		...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
		...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
		...(latestCacheHitRate !== undefined ? { latestCacheHitRate } : {}),
		...(totalCacheHitRate !== undefined ? { totalCacheHitRate } : {}),
		...(costUsd === undefined ? {} : { costUsd, costFromProvider: costFromProvider === true }),
	};
}
