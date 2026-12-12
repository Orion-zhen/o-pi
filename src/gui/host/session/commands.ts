import { readFile } from "node:fs/promises";
import path from "node:path";
import type { GuiAction } from "../../shared/protocol/actions.ts";
import type { GuiPanel } from "../../shared/protocol/state.ts";
import type { CommandSource } from "../../../harness/runtime/commands.ts";
export { listCommands, completeCommand, rejectsAttachments, type CommandSource } from "../../../harness/runtime/commands.ts";
import type { GuiHostEvent } from "../../shared/protocol/events.ts";
import type { GuiDialogs } from "./dialogs.ts";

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
