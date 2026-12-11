import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { GuiAction } from "../../shared/protocol/actions.ts";
import type { GuiPanel } from "../../shared/protocol/state.ts";
import type { GuiQueryResults } from "../../shared/protocol/queries.ts";
import type { GuiHostEvent } from "../../shared/protocol/events.ts";
import type { GuiDialogs } from "./dialogs.ts";

type Item = { name: string; description?: string };
export interface CommandSource {
	registered(): readonly Item[];
	command(name: string): { name?: string; getArgumentCompletions?(prefix: string): GuiQueryResults["complete"] | null | Promise<GuiQueryResults["complete"] | null> } | undefined;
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

export async function completeCommand(source: CommandSource, text: string): Promise<GuiQueryResults["complete"]> {
	const match = /^\/(\S+)(?:\s(.*))?$/s.exec(text);
	const name = match?.[1];
	if (!name) return [];
	const prefix = match[2] ?? "";
	const command = source.command(name);
	if (command) return await command.getArgumentCompletions?.(prefix) ?? [];
	let items: GuiQueryResults["complete"];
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

/** 界面命令复用内部操作，内置服务的命令和模板交给会话处理。 */
export async function runBuiltin(source: CommandSource, host: { cwd: string; emit(event: GuiHostEvent): void; dialogs: Pick<GuiDialogs, "ask"> }, text: string): Promise<"prompt" | GuiAction | void> {
	const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
	if (!match) return "prompt";
	const name = match[1];
	const args = match[2]?.trim() ?? "";
	if (!name || source.command(name)) return "prompt";
	const panel = (panel: GuiPanel) => host.emit({ type: "panel", panel });
	switch (name) {
		case "system": return { action: "view", view: "system" };
		case "tools": panel({ kind: "tools" }); break;
		case "telemetry":
		case "stats": host.emit({ type: "sessionTab", tab: name }); break;
		case "new":
			return { action: "new" };
		case "resume":
			if (args) return { action: "openSession", path: path.resolve(host.cwd, args) };
			panel({ kind: "sessions" });
			break;
		case "tree":
		case "fork":
			if (args) return { action: "fork", entryId: args };
			host.emit({ type: "sessionTab", tab: "tree" });
			break;
		case "name": {
			const value = args || (await host.dialogs.ask({ kind: "input", title: "会话名称", placeholder: "", initial: source.name() ?? "" }));
			if (value) return { action: "rename", name: value };
			break;
		}
		case "model":
		case "scoped-models":
			panel({ kind: "model" });
			break;
		case "thinking":
			if (args) {
				const level = source.thinking().find((level) => level === args);
				if (!level) throw new Error("无效思考级别。");
				return { action: "thinking", level };
			}
			panel({ kind: "model" });
			break;
		case "settings": panel({ kind: "settings" }); break;
		case "login":
		case "logout": panel({ kind: "auth" }); break;
		case "compact": return { action: "compact", instructions: args };
		case "export": return { action: "export", format: args === "jsonl" ? "jsonl" : "html" };
		case "import":
			if (args) return { action: "import", content: await readFile(path.resolve(host.cwd, args), "utf8") };
			panel({ kind: "import" });
			break;
		case "reload": return { action: "reload" };
		case "copy": panel({ kind: "lastReply", text: source.lastReply() ?? "" }); break;
		case "help": panel({ kind: "help" }); break;
		case "quit": host.emit({ type: "close" }); break;
		default: return "prompt";
	}
}
