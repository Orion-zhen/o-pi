import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { getCurrentSystemMessage, type SystemMessage } from "@earendil-works/pi-ai";
import type { PreparedPrompt } from "./options.ts";

function preparedSections(options: PreparedPrompt): Record<string, string> {
	const result: Record<string, string> = { preamble: options.customPrompt };
	for (const [name, text] of Object.entries(options.sections)) {
		if (text) result[name] = `<${name}>\n${text}\n</${name}>`;
	}
	return result;
}

function diffSystemPromptSections(
	previous: Record<string, string | null>,
	current: Record<string, string>,
): Record<string, string | null> | undefined {
	const patch: Record<string, string | null> = {};
	for (const [name, text] of Object.entries(current)) {
		if (previous[name] !== text) patch[name] = text;
	}
	for (const name of Object.keys(previous)) {
		if (current[name] === undefined) patch[name] = null;
	}
	return Object.keys(patch).length > 0 ? patch : undefined;
}

export function systemPromptUpdates(messages: AgentMessage[], options: PreparedPrompt): SystemMessage[] {
	const changes = diffSystemPromptSections(getCurrentSystemMessage(messages)?.sections ?? {}, preparedSections(options));
	return changes ? [{ role: "system", content: "", sections: changes, timestamp: Date.now() }] : [];
}
