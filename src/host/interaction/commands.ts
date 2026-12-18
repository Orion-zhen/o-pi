import { parseCommand, parseShellCommand, type SlashCommand } from "../../harness/context/commands.ts";
import { skillCommandName } from "../../harness/context/skills/commands.ts";
import { resolveTemplate } from "../../harness/context/templates/template.ts";
import type { WorkspaceSession } from "../../harness/session/workspace-session.ts";
import { fileSource, resourceSource } from "../../harness/workspace/resources/source.ts";
import type { CommandInfo } from "../../protocol/session-snapshot.ts";

type Item = { name: string; description?: string; argumentHint?: string };

export function commandSignal(session: WorkspaceSession, signal: AbortSignal) {
	const running = session.agent.signal;
	return running ? AbortSignal.any([signal, running]) : signal;
}

export function listCommands(session: WorkspaceSession) {
	const commands = new Map<string, CommandInfo>();
	function add({ name, description, argumentHint }: Item, origin?: string) {
		if (!commands.has(name)) commands.set(name, { name, description: description ?? "", ...(argumentHint && { argumentHint }), ...(origin && { origin }) });
	}
	for (const item of session.bindings.commands) add(item);
	for (const template of session.resources.prompts.values()) {
		if (!skillCommandName(template.name)) add(template, fileSource(template));
	}
	if (session.settingsManager.resources.value.enable_skill_commands) {
		for (const skill of session.skills) {
			add({ name: `skill:${skill.name}`, description: skill.description }, resourceSource(skill.path, skill.scope, skill.source.id !== undefined));
		}
	}
	return [...commands.values()];
}

function boundCommand(session: WorkspaceSession, input: SlashCommand | undefined) {
	if (!input) return;
	const command = session.bindings.commands.find(item => item.name === input.name);
	if (command) return { kind: "command" as const, command, args: input.args };
}

export function resolveCommand(session: WorkspaceSession, text: string) {
	const shell = parseShellCommand(text);
	if (shell) return shell;
	const input = parseCommand(text);
	if (!input) return;
	const bound = boundCommand(session, input);
	if (bound) return bound;
	const name = skillCommandName(input.name);
	if (name) return { kind: "skill", name, task: input.args.trimStart() } as const;
	return resolveTemplate(input, session.resources.prompts);
}

export async function completeCommand(session: WorkspaceSession, text: string) {
	const bound = boundCommand(session, parseCommand(text));
	return bound?.command.getArgumentCompletions?.(bound.args) ?? [];
}
