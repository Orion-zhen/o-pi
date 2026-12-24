import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { SKILL_CONTEXT_MESSAGE } from "../../../harness/context/skills/types.ts";
import { sessionEntryToContextMessages } from "../../../harness/context/messages.ts";
import type { SessionEntry } from "../../../harness/session/history/types.ts";
import { skillMarkdown } from "../../../client/chat/skill-message.ts";
import { skillView, toolDetails } from "../../../protocol/tool-details.ts";

/** 聊天记录中按 Markdown 显示的正文。工具原始输出、命令和隐藏内容不参与渲染。 */
export function* sessionMarkdown(entries: readonly SessionEntry[]) {
	for (const entry of entries) {
		for (const message of sessionEntryToContextMessages(entry)) yield* messageMarkdown(message);
	}
}

function* messageMarkdown(message: AgentMessage): Generator<string> {
	switch (message.role) {
		case "system": case "bashExecution": return;
		case "compactionSummary": case "branchSummary": yield message.summary; return;
		case "custom":
			if (!message.display) return;
			break;
		case "toolResult": {
			const { toolName, details } = message;
			if (toolName === "webfetch" && toolDetails.webfetch(details) && details.format === "markdown") yield details.preview;
			if (toolName !== "skill") return;
			break;
		}
	}
	if (message.role === "toolResult" || message.role === "custom" && message.customType === SKILL_CONTEXT_MESSAGE) {
		const skill = skillView(message.content, message.details);
		if (skill) { yield skillMarkdown(skill); return; }
	}
	if (typeof message.content === "string") {
		yield message.content;
		return;
	}
	for (const block of message.content) {
		if (block.type === "text") yield block.text;
		if (block.type === "thinking" && !block.redacted) yield block.thinking;
	}
}
