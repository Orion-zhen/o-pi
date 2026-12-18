import type { CommandInfo } from "../protocol/session-snapshot.ts";

export function draftCommand(text: string, commands: CommandInfo[]) {
	const name = /^\/(\S+)\s/.exec(text)?.[1];
	if (name) return commands.find(command => command.name === name);
}

export function commandUsage({ name, argumentHint }: CommandInfo) {
	return argumentHint ? `/${name} ${argumentHint}` : `/${name}`;
}

export function editDraft(current: string, text: string, mode: "replace" | "prepend"): string {
	return mode === "prepend" ? [text, current].filter(part => part.trim()).join("\n\n") : text;
}
