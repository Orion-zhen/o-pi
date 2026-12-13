import { contentText } from "@earendil-works/pi-ai";
import { heicHints } from "../../harness/platform/media/heic/types.ts";
import { USER_HISTORY_LIMIT, UserHistoryStore, buildInitialHistory, normalizeHistoryText } from "./input-history.ts";
import type { WorkspaceSession } from "../../harness/session/workspace-session.ts";
import { isMcpLogin } from "../../harness/tools/mcp/command.ts";
import { directoryExists } from "../../harness/workspace/filesystem/platform/node/native-filesystem.ts";
import type { RemoteWorkspace } from "../../harness/workspace/remote/workspace.ts";
import { commandSignal, resolveInput } from "./commands.ts";
import type { PromptInput } from "../../protocol/session-actions.ts";
import type { InteractionHandlers } from "./interactive-session.ts";

function messageText({ files, images, text }: PromptInput) {
	const blocks = files.filter(file => file.text.length > 0).map(file =>
		`<file name="${file.name}">\n${file.text.replace(/^\uFEFF/, "")}\n</file>\n`);
	const hints = images.flatMap(image => image.imageCount === undefined ? [] : heicHints(image.imageCount));
	return [...blocks, ...hints.map(hint => `${hint}\n`), text].join("");
}

/** 交互输入先按原文判定命令并记录历史。仅发给模型的消息需要组装附件。 */
export class InteractiveInput {
	private store = new UserHistoryStore();
	private warned = false;
	private preparing = 0;
	private mcpLogin: Promise<void> | undefined;
	history: string[] = [];

	constructor(private session: WorkspaceSession, private remote: RemoteWorkspace | undefined,
		private handlers: Pick<InteractionHandlers, "ui" | "changed" | "auth">) {}

	get running() { return this.preparing > 0; }

	async load() {
		const { session } = this;
		const records = await this.store.load(session.cwd).catch((error: unknown) => this.historyError(error));
		if (records) {
			const messages = session.messages.flatMap(message => message.role === "user"
				? [{ timestamp: message.timestamp, text: contentText(message.content, "\n") }] : []);
			this.history = buildInitialHistory(records, messages, session.sessionId);
		}
	}

	flush() { return this.store.flush(); }

	private historyError(error: unknown) {
		if (this.warned) return;
		this.warned = true;
		this.handlers.ui.notify(`输入历史不可用: ${error instanceof Error ? error.message : String(error)}`, "warning");
	}

	finishLogin() {
		if (!this.mcpLogin) return;
		this.session.mcp.current?.cancelLogin();
		return this.mcpLogin;
	}

	async submit(input: PromptInput, signal: AbortSignal) {
		const { session, handlers, remote } = this;
		const route = resolveInput(session, input.text, input.files.length + input.images.length > 0);
		if (route.kind === "builtin" && route.name === "quit") return route;
		this.preparing++;
		let login: Promise<void> | undefined;
		try {
			// 从解析命令到调用处理器期间，重载不能替换绑定的工具和服务。
			const exists = remote ? await remote.isWorkspaceDirectory(signal) : await directoryExists(session.cwd, signal);
			signal.throwIfAborted();
			if (!exists) throw new Error("工作目录不存在或不是文件夹，无法发送消息。");
			const text = normalizeHistoryText(input.text);
			if (text) {
				this.history = [...this.history.filter(entry => entry !== text), text].slice(-USER_HISTORY_LIMIT);
				void this.store.append({ cwd: session.cwd, session: session.sessionId, text }).catch((error: unknown) => this.historyError(error));
			}
			// 内置命令可能要求会话空闲，先结束输入准备再分发。
			if (route.kind === "builtin") return route;
			handlers.changed();
			if (route.kind === "bash") {
				await session.bash.executeBash(route.command, route.excludeFromContext);
			} else if (route.kind === "command") {
				const { command, args } = route;
				const cancel = commandSignal(session, signal);
				if (command.name === "mcp") {
					const task = Promise.resolve(command.run(args, cancel));
					if (isMcpLogin(args)) this.mcpLogin = login = task;
					await task;
				} else {
					try { await command.run(args, cancel); }
					catch (error) { session.bindings.notify(`command:${command.name}: ${error}`, "error"); }
				}
			} else {
				await session.prompt(messageText(input), {
					images: input.images.map(({ data, mimeType }) => ({ type: "image", data, mimeType })),
					streamingBehavior: input.behavior,
				});
			}
		} finally {
			if (login && this.mcpLogin === login) {
				this.mcpLogin = undefined;
				handlers.auth.notify(null);
			}
			this.preparing--;
			handlers.changed();
		}
	}
}
