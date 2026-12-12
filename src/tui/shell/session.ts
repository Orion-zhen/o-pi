import { Text } from "@earendil-works/pi-tui";
import type { RemoteWorkspace } from "../../harness/remote-workspaces/workspace.ts";
import type { Runtime } from "../../harness/runtime/cli.ts";
import type { DialogUI } from "../render.ts";
import type { KeybindingsManager } from "../editor/keybindings.ts";
import { theme, getEditorTheme } from "../theme/theme.ts";
import type { TUI } from "@earendil-works/pi-tui";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { formatStartupBanner } from "../views/home/banner.ts";
import { formatTitle } from "./chrome.ts";
import { formatFooter } from "./footer.ts";
import { formatHomeFooter, selectHomeTip } from "../views/home/home.ts";
import { configureTuiIconMode } from "../components/icons.ts";
import { configureMessageTimestampRenderer, userMessageText } from "../chat/message-timestamp.ts";
import { SessionEditor } from "../editor/editor.ts";
import { collectSessionState, homeSkillSummary, collectTools, collectUserMessages, countAvailableProviders } from "./snapshot.ts";
import type { TuiConfig, TuiRunStatus, TuiHomeSnapshot, TuiWorkspace } from "../types.ts";
import { buildInitialHistory, UserHistoryStore } from "../../harness/storage/user-history.ts";

export class TuiSession {
	private state: ReturnType<typeof collectSessionState>;
	private readonly history = new UserHistoryStore();
	private homeVisible: boolean;
	private editor?: SessionEditor;
	private branchQuery?: AbortController;
	private branch: string | undefined;
	status: TuiRunStatus = "ready";

	constructor(
		private readonly tui: TUI,
		private readonly ui: Pick<DialogUI, "notify">,
		private readonly runtime: Runtime,
		private readonly config: TuiConfig,
		private readonly remote: Pick<RemoteWorkspace, "target" | "worktreeGit"> | undefined,
	) {
		const ctx = runtime.session;
		this.state = collectSessionState(ctx);
		this.homeVisible = config.enabled && config.home.enabled && !ctx.sessionManager.getEntries().some(entry => entry.type === "message");
	}

	async start(keys: KeybindingsManager) {
		const { runtime: { session: ctx }, config, tui } = this;
		configureTuiIconMode(config.icons);
		configureMessageTimestampRenderer({
			dim: (text) => theme.fg("dim", text),
			userBackground: (text) => theme.bg("userMessageBg", text),
			customBackground: (text) => theme.bg("customMessageBg", text),
		});
		const messages = collectUserMessages(ctx);
		const sessionMessages = messages.map(message => ({ timestamp: message.timestamp, text: userMessageText(message) }));
		const { cwd } = ctx;
		const session = ctx.sessionManager.getSessionId();
		let warned = false;
		const warnOnce = (operation: "loaded" | "saved", error: unknown) => {
			if (warned) return;
			warned = true;
			const message = error instanceof Error ? error.message : String(error);
			this.ui.notify(`User history could not be ${operation}: ${message}`, "warning");
		};
		const records = await this.history.load(cwd).catch((error: unknown) => {
			warnOnce("loaded", error);
			return [];
		});
		const initialHistory = buildInitialHistory(records, sessionMessages, session);
		this.editor = new SessionEditor(tui, getEditorTheme(), keys, {
			initialHistory, replayHistory: [],
			getEditorSnapshot: () => this.editorSnapshot(),
			hasPendingMessages: () => ctx.input.pendingMessageCount > 0,
			getTheme: () => theme,
			record: text => { void this.history.append({ cwd, session, text }).catch(error => warnOnce("saved", error)); },
			home: this.homeVisible ? {
				config: config.home, getSnapshot: () => this.homeSnapshot(),
				onSubmit: () => this.leaveHome(), tip: selectHomeTip(session),
			} : undefined,
		});
		void this.refreshBranch();
		return this.editor;
	}

	async refreshBranch(): Promise<void> {
		this.branchQuery?.abort();
		const query = new AbortController();
		this.branchQuery = query;
		// 非 Git 工作区和断线都没有可显示的分支。
		const branch = this.remote
			? await this.remote.worktreeGit(["branch", "--show-current"], query.signal).then(result => result.code === 0 ? result.output.trimEnd() : undefined, () => undefined)
			: await promisify(execFile)("git", ["branch", "--show-current"], { cwd: this.runtime.cwd, signal: query.signal, windowsHide: true }).then(r => r.stdout.trim(), () => undefined);
		if (query.signal.aborted) return;
		this.branch = branch || undefined;
		this.redraw();
	}

	refresh(status: TuiRunStatus = this.status): void {
		this.status = status;
		this.state = collectSessionState(this.runtime.session);
		this.redraw();
	}

	redraw() {
		if (this.config.enabled && this.config.chrome.title) this.tui.terminal.setTitle(this.title());
		this.tui.requestRender();
	}

	leaveHome(): void {
		if (!this.homeVisible) return;
		this.homeVisible = false;
		this.editor?.hideHome();
	}

	async dispose(): Promise<void> {
		this.branchQuery?.abort();
		this.homeVisible = false;
		this.editor?.dispose();
		configureMessageTimestampRenderer(undefined);
		configureTuiIconMode("unicode");
		await this.history.flush();
	}

	private workspace(): TuiWorkspace {
		return this.remote ? { cwd: this.remote.target.path, remoteHost: this.remote.target.authority, git: this.branch }
			: { cwd: this.runtime.session.cwd, git: this.branch };
	}

	private editorSnapshot() {
		return { ...this.state.engine, sessionName: this.runtime.session.sessionName, thinkingLevel: this.runtime.session.thinkingLevel };
	}

	private homeSnapshot(): TuiHomeSnapshot {
		return {
			...this.workspace(), ...this.editorSnapshot(), status: this.status, context: this.state.context,
			availableProviderCount: countAvailableProviders(this.runtime.session),
			tools: collectTools(this.runtime.session), skills: homeSkillSummary(this.runtime.session, this.runtime.workspace.project),
		};
	}

	private title(): string {
		return formatTitle(this.workspace(), this.status, this.runtime.session.sessionName, this.state.engine.model?.id);
	}

	header(width: number) {
		if (this.homeVisible) return this.tui.mode === "regular" ? formatStartupBanner(this.homeSnapshot(), this.config.home, width, theme) : [];
		return this.config.enabled && this.config.chrome.header ? new Text(theme.fg("dim", this.title()), 0, 0).render(width) : [];
	}

	footer(width: number) {
		if (!this.config.enabled || !this.config.chrome.footer) return [];
		if (this.homeVisible && this.tui.mode === "fullscreen") return formatHomeFooter(this.config.home, width, theme);
		const { usage, cache, usingSubscription, context } = this.state;
		return formatFooter({ ...this.workspace(), usage, cache, usingSubscription, context,
			tools: collectTools(this.runtime.session) }, this.config.footer, width, theme);
	}
}
