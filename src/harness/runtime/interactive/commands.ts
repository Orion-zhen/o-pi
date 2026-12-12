import { readFile } from "node:fs/promises";
import path from "node:path";
import { compile } from "@earendil-works/pi-schema";
import { matchModels } from "../../models/selection/scope.ts";
import type { WorkspaceSession } from "../../session/workspace-session.ts";
import type { InteractivePresentation } from "./session.ts";
import { fileSource, resourceSource } from "../../workspace/resources/source.ts";
import { short, type SessionOperation } from "./actions.ts";

type Completion = { value: string; label: string; description?: string };
type Item = { name: string; description?: string };
export type ModelPanel = { kind: "model"; query?: string; section?: "scoped-models" | "thinking" };
export type SessionView =
	| ModelPanel
	| { kind: "tools" | "stats" | "telemetry" | "sessions" | "tree" | "settings" | "auth" | "import" | "help" | "quit" | "mcp" }
	| { kind: "system" | "lastReply"; text: string };

// 导航可能释放当前执行实例，交给调用方在本次操作结束后切换。
export type Navigation =
	| { action: "new" }
	| { action: "openSession"; path: string }
	| { action: "fork"; entryId: string }
	| { action: "import"; content: string };

type CommandOperation = Extract<SessionOperation, { action: "view" | "rename" | "model" | "thinking" | "compact" | "export" | "reload" }>;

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

export function commandSignal(session: WorkspaceSession, signal: AbortSignal) {
	const running = session.agent.signal;
	return running ? AbortSignal.any([signal, running]) : signal;
}

export function registeredCommand(session: WorkspaceSession, name: string) {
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
	for (const item of [...session.tools.commands, ...session.bindings.commands, ...builtinCommands]) add(item);
	for (const template of session.resources.prompts.values()) add(template, fileSource(template));
	if (session.settingsManager.getEnableSkillCommands()) {
		for (const skill of session.skills) {
			add({ name: `skill:${skill.name}`, description: skill.description }, resourceSource(skill.path, skill.scope, skill.source.id !== undefined));
		}
	}
	return [...commands.values()];
}

export async function completeCommand(session: WorkspaceSession, text: string): Promise<Completion[]> {
	const match = /^\/(\S+)(?:\s(.*))?$/s.exec(text);
	const name = match?.[1];
	if (!name) return [];
	const prefix = match[2] ?? "";
	const command = registeredCommand(session, name);
	if (command) return "getArgumentCompletions" in command ? await command.getArgumentCompletions(prefix) ?? [] : [];
	let items: Completion[];
	switch (name) {
		case "thinking":
			items = session.getAvailableThinkingLevels().map(level => ({ value: level, label: level }));
			break;
		case "export":
			items = [
				{ value: "html", label: "html", description: "导出为网页" },
				{ value: "jsonl", label: "jsonl", description: "导出为会话数据" },
			];
			break;
		default: return [];
	}
	return items.filter(item => item.value.startsWith(prefix.trimStart()));
}

export function resolveInput(session: WorkspaceSession, text: string, attachments: boolean) {
	const match = /^\/(\S+)(?:\s+(.*))?$/s.exec(text.trim());
	const name = match?.[1];
	const builtin = name && builtinCommands.find(item => item.name === name);
	// 注册命令以空格分隔参数，模板和技能保留原始空白。
	const raw = /^\/([^ ]+)(?: (.*))?$/s.exec(text);
	const command = raw?.[1] && registeredCommand(session, raw[1]);
	if (attachments) {
		const template = /^\/(\S+)/.exec(text)?.[1];
		if (text.startsWith("!") || builtin || command
			|| template?.startsWith("skill:") && session.skills.some(skill => `skill:${skill.name}` === template)
			|| template && session.resources.prompts.has(template))
			throw new Error("命令不支持附件，请移除附件后再执行。");
	}
	if (command) return { kind: "command", command, args: raw?.[2] ?? "" } as const;
	if (builtin) return { kind: "builtin", name: builtin.name, args: match?.[2]?.trim() ?? "" } as const;
	if (text.startsWith("!")) return { kind: "bash", command: text.replace(/^!!?/, ""), excludeFromContext: text.startsWith("!!") } as const;
	return { kind: "message" } as const;
}

const validArgument = compile(short).check;
function argument(value: string) {
	if (!validArgument(value)) throw new Error("无效命令参数。");
	return value;
}

export async function runBuiltin(
	session: WorkspaceSession, { ui, show }: Pick<InteractivePresentation, "ui" | "show">,
	{ name, args }: Extract<ReturnType<typeof resolveInput>, { kind: "builtin" }>, signal: AbortSignal,
): Promise<CommandOperation | Navigation | void> {
	switch (name) {
		case "system": return { action: "view", view: "system" };
		case "tools": case "telemetry": case "stats": case "settings": case "help": case "quit":
			return show({ kind: name });
		case "new": return { action: "new" };
		case "resume":
			if (args) return { action: "openSession", path: argument(path.resolve(session.cwd, args)) };
			return show({ kind: "sessions" });
		case "tree": case "fork":
			if (args) return { action: "fork", entryId: argument(args) };
			return show({ kind: "tree" });
		case "name": {
			const value = args || await ui.input("会话名称", "", { initial: session.sessionName ?? "", signal });
			if (value) return { action: "rename", name: argument(value) };
			return;
		}
		case "model": {
			if (!args) return show({ kind: "model" });
			const [model, other] = matchModels(args, session.modelRuntime.getAvailableSnapshot());
			if (!model || other) return show({ kind: "model", query: args });
			return { action: "model", provider: model.provider, id: model.id };
		}
		case "scoped-models": return show({ kind: "model", section: name });
		case "thinking": {
			if (!args) return show({ kind: "model", section: name });
			const level = session.getAvailableThinkingLevels().find(level => level === args);
			if (!level) throw new Error("无效思考级别。");
			return { action: "thinking", level };
		}
		case "login": case "logout": return show({ kind: "auth" });
		case "compact": return { action: "compact", instructions: argument(args) };
		case "export": return { action: "export", format: args === "jsonl" ? "jsonl" : "html" };
		case "import":
			if (args) return { action: "import", content: await readFile(path.resolve(session.cwd, args), { encoding: "utf8", signal }) };
			return show({ kind: "import" });
		case "reload": return { action: "reload" };
		case "copy": return show({ kind: "lastReply", text: session.getLastAssistantText() ?? "" });
	}
	name satisfies never;
}
