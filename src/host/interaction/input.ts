import { heicHints } from "../../harness/platform/media/heic/types.ts";
import { USER_HISTORY_LIMIT, UserHistoryStore, normalizeHistoryText } from "./input-history.ts";
import type { WorkspaceSession } from "../../harness/session/workspace-session.ts";
import { isMcpLogin } from "../../harness/context/commands.ts";
import { directoryExists } from "../../harness/workspace/filesystem/platform/node/native-filesystem.ts";
import type { RemoteWorkspace } from "../../harness/workspace/remote/workspace.ts";
import { commandSignal, resolveCommand } from "./commands.ts";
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
		private handlers: Pick<InteractionHandlers, "ui" | "changed" | "auth" | "editor">) {}

	get running() { return this.preparing > 0; }

	async load() {
		try { this.history = await this.store.load(this.session.cwd); }
		catch (error) { this.historyError(error); }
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

	clearQueue(restore = false) {
		const messages = this.session.input.clearQueue();
		if (!restore || !messages.length) return;
		const text = messages.map(message => message.text).filter(Boolean).join("\n\n");
		this.handlers.editor(text, "prepend", messages.flatMap(message => message.images));
	}

	async checkWorkspace(signal: AbortSignal) {
		const { session, remote } = this;
		const exists = remote ? await remote.isWorkspaceDirectory(signal) : await directoryExists(session.cwd, signal);
		if (!exists) throw new Error("工作目录不存在或不是文件夹，无法发送消息。");
	}

	async submit(input: PromptInput, signal: AbortSignal) {
		const { session, handlers } = this;
		const pause = session.suspension.signal;
		pause.throwIfAborted();
		const route = resolveCommand(session, input.text);
		if (route && (input.files.length || input.images.length)) throw new Error("命令不支持附件，请移除附件后再执行。");
		this.preparing++;
		let login: Promise<void> | undefined;
		try {
			// 从解析命令到调用处理器期间，重载不能替换绑定的工具和服务。
			handlers.changed();
			await this.checkWorkspace(signal);
			signal.throwIfAborted();
			pause.throwIfAborted();
			const text = normalizeHistoryText(input.text);
			if (text) {
				this.history = [...this.history.filter(entry => entry !== text), text].slice(-USER_HISTORY_LIMIT);
				void this.store.append({ cwd: session.cwd, session: session.sessionId, text }).catch((error: unknown) => this.historyError(error));
			}
			handlers.changed();
			if (route?.kind === "bash") {
				await session.bash.executeBash(route.command, route.excludeFromContext, signal);
			} else if (route?.kind === "command") {
				const { command, args } = route;
				const task = command.handler(args, session.tools.context(commandSignal(session, signal)));
				if (command.name === "mcp" && isMcpLogin(args)) this.mcpLogin = login = task;
				await task;
			} else {
				await session.prompt(route ?? messageText(input), {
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
