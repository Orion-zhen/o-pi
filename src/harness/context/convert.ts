import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import type { BashExecutionMessage } from "../session/history/messages.ts";
export const COMPACTION_SUMMARY_PREFIX = `Earlier messages were compacted into the checkpoint below.
It reflects the state at the cutoff. Later messages may supersede it.

<summary>
`;

export const COMPACTION_SUMMARY_SUFFIX = `
</summary>`;

export const BRANCH_SUMMARY_PREFIX = `The following is a summary of a branch that this conversation came back from:

<summary>
`;

export const BRANCH_SUMMARY_SUFFIX = `</summary>`;

export function bashExecutionToText(msg: BashExecutionMessage, remote = false): string {
	let text = `Ran \`${msg.command}\`\n`;
	if (msg.output) {
		text += `\`\`\`\n${msg.output}\n\`\`\``;
	} else {
		text += "(no output)";
	}
	if (msg.cancelled) {
		text += "\n\n(command cancelled)";
	} else if (msg.exitCode !== null && msg.exitCode !== undefined && msg.exitCode !== 0) {
		text += `\n\nCommand exited with code ${msg.exitCode}`;
	}
	if (msg.truncated) {
		text += `\n\n[${bashTruncationNote(msg, remote)}]`;
	}
	return text;
}

export function bashTruncationNote(msg: Pick<BashExecutionMessage, "fullOutputPath" | "fullOutputError">, remote = false): string {
	if (remote && msg.fullOutputPath) return "Output truncated. Could not save the full output: Full output is only available on the host";
	if (msg.fullOutputPath) return `Output truncated. Full output: ${msg.fullOutputPath}`;
	if (msg.fullOutputError) return `Output truncated. Could not save the full output: ${msg.fullOutputError}`;
	return "Output truncated";
}

export function convertToLlm(messages: AgentMessage[], { blockImages = false, remote = false } = {}): Message[] {
	const converted = messages
		.map((m): Message | undefined => {
			switch (m.role) {
				case "bashExecution":

					if (m.excludeFromContext) {
						return undefined;
					}
					return {
						role: "user",
						content: [{ type: "text", text: bashExecutionToText(m, remote) }],
						timestamp: m.timestamp,
					};
				case "custom": {
					const content = typeof m.content === "string" ? [{ type: "text" as const, text: m.content }] : m.content;
					return {
						role: "user",
						content,
						timestamp: m.timestamp,
					};
				}
				case "branchSummary":
					return {
						role: "user",
						content: [{ type: "text" as const, text: BRANCH_SUMMARY_PREFIX + m.summary + BRANCH_SUMMARY_SUFFIX }],
						timestamp: m.timestamp,
					};
				case "compactionSummary":
					return {
						role: "user",
						content: [
							{ type: "text" as const, text: COMPACTION_SUMMARY_PREFIX + m.summary + COMPACTION_SUMMARY_SUFFIX },
						],
						timestamp: m.timestamp,
					};
				case "system":
				case "user":
				case "assistant":
				case "toolResult":
					return m;
				default:

					m satisfies never;
					return undefined;
			}
		})
		.filter((m) => m !== undefined);
	if (!blockImages) return converted;
	return converted.map(message => {
		if (message.role !== "user" && message.role !== "toolResult") return message;
		if (!Array.isArray(message.content) || !message.content.some(block => block.type === "image")) return message;
		const disabled = "Image reading is disabled.";
		const content = message.content.map(block => block.type === "image" ? { type: "text" as const, text: disabled } : block)
			.filter((block, index, blocks) => {
				const before = blocks[index - 1];
				return !(block.type === "text" && block.text === disabled && before?.type === "text" && before.text === disabled);
			});
		return { ...message, content };
	});
}
