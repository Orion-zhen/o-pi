export interface SlashCommand { name: string; args: string }

export function parseCommand(text: string): SlashCommand | undefined {
	const match = /^\/(\S+)(?:\s(.*))?$/s.exec(text);
	if (match?.[1]) return { name: match[1], args: match[2] ?? "" };
}

export function parseShellCommand(text: string) {
	if (!text.startsWith("!")) return;
	const excludeFromContext = text.startsWith("!!");
	return { kind: "bash" as const, command: text.slice(excludeFromContext ? 2 : 1), excludeFromContext };
}

export const isMcpLogin = (args: string) => /^login(?:\s|$)/.test(args.trimStart());
