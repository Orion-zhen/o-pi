import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { WorkspaceSession } from "./session/workspace-session.ts";
import type { HarnessWorkspace } from "../bindings/session.ts";
import { collectStatsSnapshot } from "../stats/collector.ts";

type Completion = { value: string; label: string; description?: string };
type Item = { name: string; description?: string };
export interface CommandSource {
	registered(): readonly Item[];
	command(name: string): { name?: string; getArgumentCompletions?(prefix: string): Completion[] | null | Promise<Completion[] | null> } | undefined;
	templates(): readonly Item[];
	skills(): readonly Item[];
	thinking(): ThinkingLevel[];
	name(): string | undefined;
	lastReply(): string | undefined;
}

export function listCommands(source: CommandSource) {
	const commands = new Map<string, { name: string; description: string }>();
	for (const { name, description } of [...source.registered(), ...builtinCommands, ...source.templates(),
		...source.skills().map(skill => ({ ...skill, name: `skill:${skill.name}` }))]) {
		if (!commands.has(name)) commands.set(name, { name, description: description ?? "" });
	}
	return [...commands.values()];
}

export function rejectsAttachments(source: CommandSource, text: string) {
	const builtin = /^\/(\S+)/.exec(text.trim())?.[1];
	const command = /^\/([^ ]+)/.exec(text)?.[1];
	const template = /^\/(\S+)/.exec(text)?.[1];
	return text.startsWith("!") || builtinCommands.some(item => item.name === builtin)
		|| !!command && (source.command(command) !== undefined || source.skills().some(skill => `skill:${skill.name}` === command))
		|| source.templates().some(item => item.name === template);
}

const builtinCommands = ([
	["tools", "Enable/disable tools"],
	["system", "Show the current synthesized system prompt."],
	["stats", "Show current session stats."],
	["telemetry", "Show telemetry of current session."],
	["new", "新建会话"],
	["resume", "恢复会话"],
	["tree", "会话树与分支"],
	["fork", "从消息创建分支"],
	["name", "重命名会话"],
	["model", "管理模型"],
	["scoped-models", "管理模型"],
	["thinking", "思考级别"],
	["settings", "设置"],
	["login", "登录提供方"],
	["logout", "退出提供方"],
	["compact", "压缩上下文"],
	["export", "导出 HTML 或 JSONL"],
	["import", "导入 JSONL"],
	["reload", "重载资源"],
	["copy", "复制最后回复"],
	["help", "命令帮助"],
	["quit", "关闭界面"],
] as const).map(([name, description]) => ({ name, description }));

export async function completeCommand(source: CommandSource, text: string): Promise<Completion[]> {
	const match = /^\/(\S+)(?:\s(.*))?$/s.exec(text);
	const name = match?.[1];
	if (!name) return [];
	const prefix = match[2] ?? "";
	const command = source.command(name);
	if (command) return await command.getArgumentCompletions?.(prefix) ?? [];
	let items: Completion[];
	switch (name) {
		case "thinking":
			items = source.thinking().map((level) => ({ value: level, label: level }));
			break;
		case "export":
			items = [
				{ value: "html", label: "html", description: "导出为网页" },
				{ value: "jsonl", label: "jsonl", description: "导出为会话数据" },
			];
			break;
		default: return [];
	}
	return items.filter((item) => item.value.startsWith(prefix.trimStart()));
}

export function sessionCommandSource({ session }: { session: WorkspaceSession }): CommandSource {
	return {
		registered: () => [...(session.mcp.command ? [session.mcp.command] : []), ...session.tools.commands, ...session.bindings.commands],
		command: name => name === "mcp" ? session.mcp.command : session.tools.commands.find(c => c.name === name) ?? session.bindings.commands.find(c => c.name === name),
		templates: () => session.promptTemplates,
		skills: () => [...session.resources.skills.values()],
		thinking: () => session.getAvailableThinkingLevels(),
		name: () => session.sessionName,
		lastReply: () => session.getLastAssistantText(),
	};
}

export async function sessionStats(session: WorkspaceSession, workspace: HarnessWorkspace) {
	const { sessionManager } = session;
	const system = await session.readSystemPrompt();
	return collectStatsSnapshot({ cwd: workspace.site.cwd({ cwd: session.cwd }), model: session.model, getEntries: () => sessionManager.getEntries(),
		getBranch: () => sessionManager.getBranch(), isUsingSubscription: () => !!session.model && session.modelRuntime.isUsingOAuth(session.model.provider),
		isIdle: () => session.isIdle, getContextUsage: () => session.recovery.getContextUsage(), getSystemPrompt: () => system,
		getSystemPromptOptions: () => session.loadout.promptOptions }, { getAllTools: () => session.loadout.getAllTools(),
		getActiveTools: () => session.loadout.getActiveToolNames(), getThinkingLevel: () => session.thinkingLevel });
}
