import type { WorkspaceSession } from "../../harness/session/workspace-session.ts";
import { fileSource, resourceSource } from "../../harness/workspace/resources/source.ts";

type Item = { name: string; description?: string };

export function commandSignal(session: WorkspaceSession, signal: AbortSignal) {
	const running = session.agent.signal;
	return running ? AbortSignal.any([signal, running]) : signal;
}

function registeredCommand(session: WorkspaceSession, name: string) {
	const mcp = session.mcp.command;
	if (mcp && name === mcp.name) return { ...mcp, run: mcp.handler };
	const tool = session.tools.commands.find(item => item.name === name);
	if (tool) return { ...tool, run: (args: string, signal: AbortSignal) => tool.handler(args, session.tools.context(signal)) };
	const service = session.bindings.commands.find(item => item.name === name);
	if (service) return { ...service, run: (args: string, signal: AbortSignal) => service.handler(args, session.bindings.context(signal)) };
}

export function listCommands(session: WorkspaceSession) {
	const commands = new Map<string, { name: string; description: string; origin?: string }>();
	function add({ name, description }: Item, origin?: string) {
		if (!commands.has(name)) commands.set(name, { name, description: description ?? "", ...(origin && { origin }) });
	}
	const mcp = session.mcp.command;
	if (mcp) add(mcp);
	for (const item of [...session.tools.commands, ...session.bindings.commands]) add(item);
	for (const template of session.resources.prompts.values()) add(template, fileSource(template));
	if (session.settingsManager.resources.value.enable_skill_commands) {
		for (const skill of session.skills) {
			add({ name: `skill:${skill.name}`, description: skill.description }, resourceSource(skill.path, skill.scope, skill.source.id !== undefined));
		}
	}
	return [...commands.values()];
}

const commandPattern = /^\/(\S+)(?:\s(.*))?$/s;

export async function completeCommand(session: WorkspaceSession, text: string) {
	const match = commandPattern.exec(text);
	const name = match?.[1];
	if (!name) return [];
	const prefix = match[2] ?? "";
	const command = registeredCommand(session, name);
	return command && "getArgumentCompletions" in command ? await command.getArgumentCompletions(prefix) ?? [] : [];
}

export function resolveInput(session: WorkspaceSession, text: string, attachments: boolean) {
	const match = commandPattern.exec(text);
	const name = match?.[1];
	const command = name && registeredCommand(session, name);
	if (attachments && (text.startsWith("!") || command
		|| name?.startsWith("skill:") && session.skills.some(skill => `skill:${skill.name}` === name)
		|| name && session.resources.prompts.has(name))) {
		throw new Error("命令不支持附件，请移除附件后再执行。");
	}
	if (command) return { kind: "command", command, args: match[2] ?? "" } as const;
	if (text.startsWith("!")) return { kind: "bash", command: text.replace(/^!!?/, ""), excludeFromContext: text.startsWith("!!") } as const;
	return { kind: "message" } as const;
}
