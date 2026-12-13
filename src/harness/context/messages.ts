import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ContextEditEntry, SessionEntry } from "../session/history/types.ts";

export function sessionEntryToContextMessages(entry: SessionEntry): AgentMessage[] {
	switch (entry.type) {
		case "message": {
			const { message } = entry;
			if (message.role === "system" && message.content == null) return [{ ...message, content: "" }];
			if ((message.role === "user" || message.role === "assistant" || message.role === "toolResult") && message.content == null) {
				return [{ ...message, content: [] }];
			}
			return [message];
		}
		case "custom_message":
			return [{
				role: "custom", customType: entry.customType, content: entry.content ?? [],
				display: entry.display, details: entry.details, timestamp: new Date(entry.timestamp).getTime(),
			}];
		case "branch_summary":
			if (!entry.summary) return [];
			return [{
				role: "branchSummary", summary: entry.summary, fromId: entry.fromId,
				timestamp: new Date(entry.timestamp).getTime(),
			}];
		case "compaction": {
			const summary: AgentMessage = {
				role: "compactionSummary", summary: entry.summary, tokensBefore: entry.tokensBefore,
				timestamp: new Date(entry.timestamp).getTime(),
			};
			return entry.systemMessage ? [entry.systemMessage, summary] : [summary];
		}
		default: return [];
	}
}

export function projectContextEntry(entry: SessionEntry, edit: ContextEditEntry | undefined): AgentMessage[] {
	if (edit?.replacement === null) return [];
	const messages = sessionEntryToContextMessages(entry);
	if (!edit) return messages;

	const { content } = edit.replacement;
	return messages.map(message => {
		if (message.role !== "user" && message.role !== "assistant" && message.role !== "toolResult" && message.role !== "custom") {
			return message;
		}
		const updated = { ...message };
		updated.content = (message.role === "assistant" || message.role === "toolResult") && typeof content === "string"
			? [{ type: "text", text: content }]
			: content;
		return updated;
	});
}
