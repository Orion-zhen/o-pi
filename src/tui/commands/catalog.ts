import { commandUsage } from "../../client/draft.ts";
import { parseCommand } from "../../harness/context/commands.ts";
import { compile } from "@earendil-works/pi-schema";
import { short } from "../../protocol/schema.ts";
import { CODEX_SPEEDS, isCodexSpeed } from "../../harness/models/codex-speed/types.ts";
import { matchModels } from "../../harness/models/selection/reference.ts";
import type { CommandInfo, SessionSnapshot } from "../../protocol/session-snapshot.ts";
import type { Workbench } from "../workbench/workbench.ts";
import { line } from "../ui/theme.ts";
import { modelSuggestions } from "./models.ts";

const validArgument = compile(short).check;

const local = {
	panel: "开关面板", files: "浏览工作区文件和 Git 变更", help: "快捷键与命令", quit: "退出终端",
	new: "新建会话", tree: "会话树与分支", fork: "从消息创建分支", name: "重命名会话",
	model: "选择模型", "scoped-models": "管理常用模型和顺序", thinking: "思考级别", "codex-speed": "设置 OpenAI 请求档位",
	settings: "会话设置", login: "登录提供方", logout: "退出提供方", tools: "选择工具", reload: "重载资源",
	system: "查看系统提示词", stats: "查看会话统计", telemetry: "查看遥测", usage: "查看用量和余额",
	export: "导出 JSONL", import: "导入 JSONL", copy: "复制最后回复",
};

export function isLocal(name: string): name is keyof typeof local { return Object.hasOwn(local, name); }

export function commands(items: CommandInfo[]) {
	const entries: CommandInfo[] = [
		...Object.entries(local).map(([name, description]) => ({ name, description })),
		...items.filter(item => !isLocal(item.name)),
	];
	return entries.map(command => ({
		label: line(commandUsage(command)), value: `/${command.name}`, description: line(command.description),
	}));
}

export function completeLocal(snapshot: SessionSnapshot, name: string, prefix: string) {
	if (!isLocal(name)) return;
	if (name === "model") return modelSuggestions(snapshot, prefix);
	let values: readonly string[];
	switch (name) {
		case "thinking": values = snapshot.model?.thinking.levels ?? []; break;
		case "codex-speed": values = CODEX_SPEEDS; break;
		case "export": values = ["jsonl"]; break;
		case "usage": values = ["refresh"]; break;
		default: return [];
	}
	return values.filter(value => value.startsWith(prefix.trimStart())).map(value => ({ value, label: value }));
}

export function localCommand(text: string, snapshot: SessionSnapshot | null) {
	const command = parseCommand(text);
	if (!command) return;
	const { name } = command;
	const args = command.args.trimStart();
	if (isLocal(name)) return { name, args };
	if (name === "mcp" && !args && snapshot?.commands.some(item => item.name === name && !item.origin)) return { name, args } as const;
}

export function runLocal(ui: Workbench, { name, args }: NonNullable<ReturnType<typeof localCommand>>) {
	const { snapshot, send, popups } = ui;
	switch (name) {
		case "panel": case "files": case "help": case "tools": case "stats": case "settings": case "telemetry": case "copy": case "quit":
			return ui.activate(name);
		case "new": case "reload": return send({ action: name });
		case "tree": case "fork": return args ? send({ action: "fork", entryId: args }) : ui.activate("tree");
		case "name": {
			const rename = (value: string) => {
				if (!validArgument(value)) return ui.flash("无效会话名称。");
				if (value) void send({ action: "rename", name: value });
			};
			if (args) return rename(args);
			return popups.show({ kind: "field", title: "会话名称", placeholder: snapshot?.name ?? "", submit: rename });
		}
		case "model": {
			const [model, other] = matchModels(args, snapshot?.models ?? []);
			if (!model || other) return popups.panel({ kind: "model", query: args });
			return send({ action: "model", provider: model.provider, id: model.id });
		}
		case "scoped-models": return popups.panel({ kind: name });
		case "thinking": {
			if (!args) return ui.activate("thinking");
			const level = snapshot?.model?.thinking.levels.find(value => value === args);
			return level ? send({ action: "thinking", level }) : ui.flash("无效思考级别。");
		}
		case "codex-speed": return isCodexSpeed(args) ? send({ action: "codexSpeed", speed: args }) : ui.flash("用法: /codex-speed normal|fast|ultrafast");
		case "login": case "logout": return popups.panel({ kind: "auth" });
		case "mcp": return popups.panel({ kind: "settings", category: "mcp" });
		case "system": return popups.report({ query: "systemPrompt" });
		case "usage":
			if (args && args !== "refresh") return ui.flash("用法: /usage [refresh]");
			return popups.report({ query: "usage", refresh: !!args });
		case "export": return args === "jsonl" ? ui.exportSession().catch(ui.error) : ui.flash("终端仅支持 /export jsonl。");
		case "import":
			if (args) return send({ action: "import", path: args });
			if (!snapshot) return ui.flash("会话尚未就绪");
			return popups.show({
				kind: "field", title: "导入会话", placeholder: "JSONL 路径",
				submit: value => {
					const path = value.trim();
					if (path) send({ action: "import", path });
				},
			});
	}
	name satisfies never;
}
