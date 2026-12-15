import { projectContextEntry } from "../../context/messages.ts";
import type { ContextEdit, ContextEditEntry, ProjectedSessionEntry, SessionEntry, SessionProjection } from "./types.ts";

function getSessionContextSettings(path: SessionEntry[]): Pick<SessionProjection, "thinkingLevel" | "model"> {
	let thinkingLevel: string | undefined;
	let model: { provider: string; modelId: string } | null = null;

	for (const entry of path) {
		if (entry.type === "thinking_level_change") {
			thinkingLevel = entry.thinkingLevel;
		} else if (entry.type === "model_change") {
			model = { provider: entry.provider, modelId: entry.modelId };
		} else if (entry.type === "message" && entry.message.role === "assistant") {
			model = { provider: entry.message.provider, modelId: entry.message.model };
		}
	}

	return { thinkingLevel, model };
}

/** 传入已选定的分支，保留压缩后的原始条目供聊天记录展示。 */
export function buildContextEntries(path: SessionEntry[]): SessionEntry[] {
	const compaction = path.findLast(entry => entry.type === "compaction");
	if (!compaction) return path;
	const boundary = path.lastIndexOf(compaction);
	const start = path.findIndex(entry => entry.id === compaction.firstKeptEntryId);
	const kept = start < 0 ? [] : path.slice(start, boundary)
		.filter(entry => entry.type !== "message" || entry.message.role !== "system");
	return [compaction, ...kept, ...path.slice(boundary + 1)];
}

export function previewContextEdits({ entries }: SessionProjection, edits: ContextEdit[]) {
	const changes = new Map(edits.map(edit => [edit.targetId, edit]));
	return entries.flatMap(({ sourceEntry, messages }) => {
		const edit = changes.get(sourceEntry.id);
		return edit ? projectContextEntry(sourceEntry, edit) : messages;
	});
}

/** 模型与思考级别沿用完整分支，只有消息应用压缩和上下文编辑。 */
export function buildSessionProjection(path: SessionEntry[]): SessionProjection {
	const { thinkingLevel, model } = getSessionContextSettings(path);
	const contextEntries = buildContextEntries(path);
	const edits = new Map<string, ContextEditEntry>();
	for (const entry of contextEntries) {
		if (entry.type === "context_edit") edits.set(entry.targetId, entry);
	}
	const projectedEntries = contextEntries.map(
		(sourceEntry, index): ProjectedSessionEntry => ({
			sourceEntry,
			// 保留区可能包含旧压缩条目，只有最新摘要进入上下文。
			messages:
				sourceEntry.type === "compaction" && index > 0
					? []
					: projectContextEntry(sourceEntry, edits.get(sourceEntry.id)),
		}),
	);
	return {
		branch: path,
		entries: projectedEntries,
		messages: projectedEntries.flatMap((entry) => entry.messages),
		thinkingLevel,
		model,
	};
}
