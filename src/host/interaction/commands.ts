import type { WorkspaceSession } from "../../harness/session/workspace-session.ts";
import { fileSource, resourceSource } from "../../harness/workspace/resources/source.ts";

type Item = { name: string; description?: string };

export function commandSignal(session: WorkspaceSession, signal: AbortSignal) {
	const running = session.agent.signal;
	return running ? AbortSignal.any([signal, running]) : signal;
}

export function listCommands(session: WorkspaceSession) {
	const commands = new Map<string, { name: string; description: string; origin?: string }>();
	function add({ name, description }: Item, origin?: string) {
		if (!commands.has(name)) commands.set(name, { name, description: description ?? "", ...(origin && { origin }) });
	}
	for (const item of session.bindings.commands) add(item);
	for (const template of session.resources.prompts.values()) add(template, fileSource(template));
	if (session.settingsManager.resources.value.enable_skill_commands) {
		for (const skill of session.skills) {
			add({ name: `skill:${skill.name}`, description: skill.description }, resourceSource(skill.path, skill.scope, skill.source.id !== undefined));
		}
	}
	return [...commands.values()];
}

function parseCommand(session: WorkspaceSession, text: string) {
	const match = /^\/(\S+)(?:\s(.*))?$/s.exec(text);
	const name = match?.[1];
	if (!name) return;
	return { name, command: session.bindings.commands.find(item => item.name === name), args: match[2] ?? "" };
}

export async function completeCommand(session: WorkspaceSession, text: string) {
	const input = parseCommand(session, text);
	return input?.command?.getArgumentCompletions?.(input.args) ?? [];
}

export function resolveInput(session: WorkspaceSession, text: string, attachments: boolean) {
	const input = parseCommand(session, text);
	const bash = text.startsWith("!");
	if (attachments) {
		const name = input?.name;
		const template = name && session.resources.prompts.has(name);
		const skill = name?.startsWith("skill:") && session.skills.some(item => `skill:${item.name}` === name);
		if (bash || input?.command || template || skill) throw new Error("命令不支持附件，请移除附件后再执行。");
	}
	if (input?.command) return { kind: "command", command: input.command, args: input.args } as const;
	if (bash) return { kind: "bash", command: text.replace(/^!!?/, ""), excludeFromContext: text.startsWith("!!") } as const;
	return { kind: "message" } as const;
}
