import type { ExtensionAPI, ExtensionContext, ReadonlyFooterDataProvider } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import type { CliRemoteWorkspace } from "../../harness/remote-workspaces/cli/run.ts";
import { formatStartupBanner } from "../views/home/banner.ts";
import { clearChrome, formatStatus, formatTitle, TUI_STATUS_KEY, workingIndicatorOptions } from "./chrome.ts";
import { formatFooter } from "./footer.ts";
import { formatHomeFooter, selectHomeTip } from "../views/home/home.ts";
import { configureTuiIconMode } from "../components/icons.ts";
import { configureMessageTimestampRenderer, resetUserMessageTimestamps, userMessageText } from "../chat/message-timestamp.ts";
import { SessionEditor } from "../editor/editor.ts";
import { collectSessionState, homeSkillSummary, collectTools, collectUserMessages, countAvailableProviders } from "./snapshot.ts";
import type { TuiConfig, TuiRunStatus, TuiHomeSnapshot, TuiWorkspace } from "../types.ts";
import { buildInitialHistory, UserHistoryStore } from "../../harness/storage/user-history.ts";

type EditorFactory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;

export class TuiSession {
	private state: ReturnType<typeof collectSessionState>;
	private readonly skills: ReturnType<typeof homeSkillSummary>;
	private readonly history = new UserHistoryStore();
	private homeVisible: boolean;
	private footerData: ReadonlyFooterDataProvider | undefined;
	private editor: SessionEditor | undefined;
	private editorFactory: EditorFactory | undefined;
	private previousEditorFactory: EditorFactory | undefined;
	private branchQuery?: AbortController;
	private branch: string | undefined;
	status: TuiRunStatus = "ready";

	constructor(
		private readonly pi: ExtensionAPI,
		private readonly ctx: ExtensionContext,
		private readonly config: TuiConfig,
		private readonly remote: CliRemoteWorkspace | undefined,
		private readonly isClosed: () => boolean,
	) {
		this.state = collectSessionState(ctx);
		this.homeVisible = config.home.enabled && !ctx.sessionManager.getEntries().some(entry => entry.type === "message");
		this.skills = homeSkillSummary(pi, ctx, remote?.project);
	}

	async start(replaySessionMessages: boolean): Promise<void> {
		const { ctx, config } = this;
		configureTuiIconMode(config.icons);
		configureMessageTimestampRenderer({
			dim: (text) => ctx.ui.theme.fg("dim", text),
			userBackground: (text) => ctx.ui.theme.bg("userMessageBg", text),
			customBackground: (text) => ctx.ui.theme.bg("customMessageBg", text),
		});
		const messages = collectUserMessages(ctx);
		resetUserMessageTimestamps(messages);
		const sessionMessages = messages.map(message => ({ timestamp: message.timestamp, text: userMessageText(message) }));
		const { cwd } = ctx;
		const session = ctx.sessionManager.getSessionId();
		let warned = false;
		const warnOnce = (operation: "loaded" | "saved", error: unknown) => {
			if (warned) return;
			warned = true;
			const message = error instanceof Error ? error.message : String(error);
			ctx.ui.notify(`User history could not be ${operation}: ${message}`, "warning");
		};
		const records = await this.history.load(cwd).catch((error: unknown) => {
			if (!this.isClosed()) warnOnce("loaded", error);
			return [];
		});
		if (this.isClosed()) return;
		const initialHistory = buildInitialHistory(records, sessionMessages, session);
		const replayHistory = replaySessionMessages ? sessionMessages.map(message => message.text) : [];
		this.previousEditorFactory = ctx.ui.getEditorComponent();
		this.editorFactory = (tui, theme, keybindings) => {
			this.editor?.dispose();
			this.editor = new SessionEditor(tui, theme, keybindings, {
				initialHistory, replayHistory,
				getEditorSnapshot: () => this.editorSnapshot(),
				hasPendingMessages: () => ctx.hasPendingMessages(),
				getTheme: () => ctx.ui.theme,
				record: text => { void this.history.append({ cwd, session, text }).catch(error => warnOnce("saved", error)); },
				home: this.homeVisible ? {
					config: config.home, getSnapshot: () => this.homeSnapshot(),
					onSubmit: () => this.leaveHome(), tip: selectHomeTip(session),
				} : undefined,
			});
			return this.editor;
		};
		ctx.ui.setEditorComponent(this.editorFactory);
		ctx.ui.setWorkingIndicator(workingIndicatorOptions(config, ctx.ui.theme));
		this.installChrome();
		await this.refreshBranch();
	}

	async refreshBranch(): Promise<void> {
		if (!this.remote || this.isClosed()) return;
		this.branchQuery?.abort();
		const query = new AbortController();
		this.branchQuery = query;
		// 非 Git 工作区和断线都没有可显示的分支。
		const branch = await this.remote.worktreeGit(["branch", "--show-current"], query.signal).then(result => result.code === 0 ? result.output.trimEnd() : undefined, () => undefined);
		if (query.signal.aborted) return;
		this.branch = branch || undefined;
		this.redraw();
	}

	refresh(status: TuiRunStatus = this.status): void {
		this.status = status;
		this.state = collectSessionState(this.ctx);
		this.redraw();
	}

	/** setStatus 是 Pi 公开的重绘入口。 */
	redraw(): void {
		this.updateTitle();
		this.ctx.ui.setStatus(TUI_STATUS_KEY, formatStatus(this.status, this.ctx.ui.theme));
	}

	leaveHome(): void {
		if (!this.homeVisible) return;
		this.homeVisible = false;
		this.editor?.hideHome();
		if (!this.config.chrome.header) this.ctx.ui.setHeader(undefined);
	}

	async dispose(): Promise<void> {
		this.branchQuery?.abort();
		this.homeVisible = false;
		this.editor?.dispose();
		if (this.editorFactory !== undefined && this.ctx.ui.getEditorComponent() === this.editorFactory) {
			this.ctx.ui.setEditorComponent(this.previousEditorFactory);
		}
		configureMessageTimestampRenderer(undefined);
		resetUserMessageTimestamps([]);
		configureTuiIconMode("unicode");
		clearChrome(this.ctx);
		await this.history.flush();
	}

	private workspace(): TuiWorkspace {
		return this.remote ? { cwd: this.remote.target.path, remoteHost: this.remote.target.authority, git: this.branch }
			: { cwd: this.ctx.cwd, git: this.footerData?.getGitBranch() ?? undefined };
	}

	private editorSnapshot() {
		return { ...this.state.engine, sessionName: this.pi.getSessionName(), thinkingLevel: this.pi.getThinkingLevel() };
	}

	private homeSnapshot(): TuiHomeSnapshot {
		return {
			...this.workspace(), ...this.editorSnapshot(), status: this.status, context: this.state.context,
			availableProviderCount: countAvailableProviders(this.ctx),
			tools: collectTools(this.pi, this.ctx.sessionManager), skills: this.skills(),
		};
	}

	private title(): string {
		return formatTitle(this.workspace(), this.status, this.pi.getSessionName(), this.state.engine.model?.id);
	}

	private installChrome(): void {
		const { ctx, config } = this;
		ctx.ui.setFooter(config.chrome.footer ? (tui, theme, provider) => {
			this.footerData = provider;
			const unsubscribe = provider.onBranchChange(() => {
				this.updateTitle();
				tui.requestRender();
			});
			return {
				render: (width) => {
					if (this.homeVisible && tui.mode === "fullscreen") return formatHomeFooter(config.home, width, theme);
					const { usage, cache, usingSubscription, context } = this.state;
					return formatFooter({ ...this.workspace(), usage, cache, usingSubscription, context,
						tools: collectTools(this.pi, ctx.sessionManager) }, config.footer, width, theme);
				},
				invalidate() {}, dispose: unsubscribe,
			};
		} : undefined);
		ctx.ui.setHeader(this.homeVisible || config.chrome.header ? (tui, theme) => ({
			render: (width) => this.homeVisible
				? tui.mode === "regular" ? formatStartupBanner(this.homeSnapshot(), config.home, width, theme) : []
				: new Text(theme.fg("dim", this.title()), 0, 0).render(width),
			invalidate() {},
		}) : undefined);
		this.redraw();
	}

	private updateTitle(): void {
		if (this.config.chrome.title) this.ctx.ui.setTitle(this.title());
	}
}
