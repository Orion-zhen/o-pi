import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { isSkillLoadDetails, SKILL_CONTEXT_MESSAGE } from "../../../harness/context/skills/types.ts";
import { sessionEntryToContextMessages } from "../../../harness/session/history/projection.ts";
import type { SessionEntry } from "../../../harness/session/history/types.ts";
import { skillMarkdown } from "../../../harness/runtime/presentation/messages/skill-facts.ts";
import { toolDetails } from "../../../harness/runtime/presentation/messages/tool-details.ts";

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
			if (message.customType === SKILL_CONTEXT_MESSAGE && isSkillLoadDetails(message.details)) {
				yield skillMarkdown(message.content, message.details);
				return;
			}
			break;
		case "toolResult": {
			const { toolName, details } = message;
			if (toolName === "webfetch" && toolDetails.webfetch(details) && details.format === "markdown") yield details.preview;
			if (toolName !== "skill") return;
			if (isSkillLoadDetails(details)) {
				yield skillMarkdown(message.content, details);
				return;
			}
			break;
		}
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
