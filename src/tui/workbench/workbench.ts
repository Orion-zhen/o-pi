import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
	HStack, TuiAltScreen, VStack, decodePrintableKey, isKeyRelease, isKeyRepeat, matchesKey, parseKey, sliceByColumn, visibleWidth,
	type OverlayHandle, type Terminal, type TerminalColors, type TuiMouseEvent, type TuiStopOptions,
} from "@earendil-works/pi-tui";
import { bindRequests, type HostConnection } from "../../protocol/connection.ts";
import type { BoundAction, ClientAction, ReportKind } from "../../protocol/actions.ts";
import type { Query } from "../../protocol/queries.ts";
import type { SessionNotice } from "../../protocol/dialogs.ts";
import type { OfflineHistory, SessionSnapshot } from "../../protocol/session-snapshot.ts";
import type { HostEvent } from "../../protocol/events.ts";
import type { StatsSnapshot } from "../../harness/observability/stats/types.ts";
import type { LiveTelemetryReport } from "../../harness/observability/telemetry/report/types.ts";
import { editDraft } from "../../client/draft.ts";
import { fileReference } from "../../client/file-reference.ts";
import { canResumeSession, interruptAction } from "../../client/interrupt.ts";
import { localCommand, runLocal } from "../commands/catalog.ts";
import { cycleModel, cycleThinking } from "../commands/models.ts";
import { Composer, type Draft } from "../composer/composer.ts";
import { Popups } from "../overlays/popups.ts";
import { SidePanel } from "../sidebar/side-panel.ts";
import { Transcript } from "../transcript/transcript.ts";
import { overlayWidth } from "../ui/popup.ts";
import { telemetryText } from "../ui/reports.ts";
import { line, Theme } from "../ui/theme.ts";
import { TopBar } from "./top-bar.ts";
import { welcome } from "./welcome.ts";

const noSession = "请先选择有效会话。";
type Selection = Extract<HostEvent, { type: "selected" }>;
export type Action = "panel" | "tree" | "sessions" | "files" | "stats" | "telemetry" | "file" | "history" | "restore" | "pause" | "abort"
	| "help" | "model" | "tools" | "thinking" | "settings" | "copy" | "quit";

export class Workbench extends TuiAltScreen {
	readonly theme = new Theme();
	readonly popups = new Popups(this);
	private readonly side = new SidePanel(this);
	private readonly bar = new TopBar(this);
	private readonly transcript = new Transcript(this);
	private readonly main: VStack;
	private composer = new Composer(this);
	private panel: "auto" | "open" | "closed" = "auto";
	private floating: OverlayHandle | undefined;
	private lastPress: { key: "escape" | "ctrl+c"; time: number } | undefined;

	readonly requests;
	session: (Selection["session"] & ReturnType<Workbench["requests"]["session"]>) | null = null;
	history: SessionSnapshot | OfflineHistory | null = null;
	stats: StatsSnapshot | undefined;
	private telemetry: LiveTelemetryReport | undefined;
	private report: ReportKind | undefined;
	notices: SessionNotice[] = [];
	private readonly drafts = new Map<string, Draft>();

	constructor(terminal: Terminal, readonly client: HostConnection, private quit: () => void) {
		super(terminal, true, undefined, { mouse: true, wheelScrollLines: "auto", scrollToEndIndicator: () => this.theme.selected(" ↓ 最新 ") });
		this.requests = bindRequests(client);
		const intro = () => terminal.rows >= 13 && terminal.columns >= 44 && !this.notices.length &&
			!!this.snapshot && !this.snapshot.running && !this.snapshot.entries.some(entry => entry.messages.some(message => message.role !== "system"));
		this.main = new VStack([
			{ component: this.bar, basis: 1, shrink: 0 },
			{ render: width => [this.theme.rule("─".repeat(width))], invalidate() {} },
			{ component: welcome(this), basis: 0, grow: 1, visible: intro },
			{ component: this.transcript, basis: 0, grow: 1, visible: () => !intro() },
			this.composer,
		]);
		this.setLayoutRoot(new HStack([
			{ component: this.main, basis: 64, grow: 2 },
			{ component: this.side, basis: 36, grow: 1, maxSize: 56, visible: () => this.docked },
		]));
		this.setFocus(this.composer);
		this.onTerminalColorSchemeChange(() => this.refreshTheme());
		this.addInputListener(data => {
			if (this.composer.clipboard.consume(data)) return { consume: true };
			if (isKeyRelease(data) || !this.shortcut(data)) return;
			this.requestRender();
			return { consume: true };
		});
		const connection = this.client.connect(event => {
			this.accept(event);
			this.requestRender();
		});
		connection.attend({ focused: true, destination: null });
	}

	get sessionId() { return this.session?.id ?? null; }

	get snapshot() {
		return this.history && "canSubmit" in this.history ? this.history : null;
	}

	override start() {
		super.start();
		this.setTerminalColorSchemeNotifications(true);
		this.refreshTheme();
	}

	protected override beforeTerminalStop(options: TuiStopOptions) {
		this.side.endSearch();
		this.composer.clipboard.cancel();
		this.composer.stop();
		super.beforeTerminalStop(options);
	}

	private refreshTheme() {
		const apply = (colors: TerminalColors) => {
			if (this.stopped) return;
			this.theme.update(colors);
			this.invalidate();
			this.requestRender();
		};
		void this.queryTerminalColors({ timeoutMs: 200, onLateReply: apply }).then(apply);
	}

	readonly activate = (name: Action) => {
		switch (name) {
			case "pause": case "abort": return this.send({ action: name });
			case "restore": {
				const queue = this.snapshot?.queue;
				if (!queue?.steering.length && !queue?.followUp.length) return this.flash("没有排队消息");
				this.setFocus(this.composer);
				return this.send({ action: "clearQueue", restore: true });
			}
			case "file":
				this.setFocus(this.composer);
				return this.composer.startReference();
			case "history": return this.popups.inputHistory();
			case "panel": return this.panel === "open" ? this.leavePanel(true) : this.openPanel(this.side.tab);
			case "tree": case "stats": case "sessions": case "files": return this.openPanel(name);
			case "quit": return this.quit();
			case "copy": return void this.copyReply().catch(this.error);
			case "telemetry": return this.popups.show({
				kind: "text", title: "遥测", preferredWidth: 68,
				text: (theme, width) => this.telemetry ? telemetryText(this.telemetry, theme, width) : theme.muted("暂无数据"),
			}, "telemetry");
			default: return this.popups.panel({ kind: name });
		}
	};

	readonly query: Query = value => this.session ? this.session.query(value) : Promise.reject(new Error(noSession));

	readonly send = async (...actions: BoundAction[]) => {
		const { session } = this;
		if (!session) return this.error(new Error(noSession));
		for (const action of actions) {
			try { await session.dispatch(action); }
			catch (error) {
				if (action.action === "prompt") this.writeDraft(session.id, action.text, "prepend", action.images);
				return this.error(error);
			}
		}
	};

	async exportSession() {
		const { name, content } = await this.query({ query: "export", format: "jsonl" });
		const file = resolve(name);
		await writeFile(file, content, { flag: "wx" });
		this.flash(`已导出 ${file}`);
	}

	private async copyReply() {
		const text = await this.query({ query: "lastReply" });
		if (!text) return this.flash("暂无回复");
		this.terminal.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
		this.flash("已请求终端复制最后回复");
	}

	submit(text: string, behavior: "steer" | "followUp") {
		const { images } = this.composer;
		if (!text && !images.length) {
			if (this.snapshot && canResumeSession(this.snapshot)) this.send({ action: "resume" });
			return;
		}
		const command = localCommand(text, this.snapshot);
		if (command) {
			if (images.length) {
				this.composer.setText(text);
				return this.flash("命令不支持附件，请移除附件后再执行。");
			}
			this.composer.addToHistory(text);
			return runLocal(this, command);
		}
		if (!this.snapshot?.canSubmit) {
			this.composer.setText(text);
			return this.flash("当前会话暂时无法发送");
		}
		if (text) this.composer.addToHistory(text);
		this.composer.images = [];
		this.transcript.scrollToEnd();
		this.send({ action: "prompt", text, behavior, images, files: [] });
	}

	navigate(action: Extract<ClientAction, { action: "new" | "openSession" | "navigate" | "fork" }>) {
		this.leavePanel();
		if (action.action === "openSession") void this.requests.global.dispatch(action).catch(this.error);
		else this.send(action);
	}

	referenceFile(path: string) {
		let reference: string;
		try { reference = fileReference(path); }
		catch (error) { return this.flash(error instanceof Error ? error.message : String(error)); }
		this.leavePanel();
		this.composer.startReference(reference);
	}

	readonly insert = (text: string) => {
		this.leavePanel();
		this.composer.insertTextAtCursor(text);
	};

	private writeDraft(id: string, text: string, mode: "replace" | "prepend", images: Draft["images"] = []) {
		const current = id === this.sessionId;
		const draft = current ? this.composer.draft : this.drafts.get(id);
		const value = {
			text: editDraft(draft?.text ?? "", text, mode),
			images: mode === "prepend" && draft ? [...images, ...draft.images] : images,
		};
		if (current) this.composer.draft = value;
		else this.drafts.set(id, value);
	}

	private select({ session, draftFrom }: Selection) {
		if (this.session) {
			this.drafts.set(this.session.id, this.composer.draft);
			// 取消旧补全，替换编辑器以隔离撤销记录和粘贴缓冲区。
			this.composer.clipboard.cancel();
			this.composer.stop();
			this.composer.setText("");
			this.main.removeChild(this.composer);
			this.composer = new Composer(this);
			this.main.addChild(this.composer);
		}
		if (this.session?.id !== session?.id) this.transcript.reset();
		this.session = session && { ...session, ...this.requests.session(session.id) };
		this.history = null;
		this.stats = undefined;
		this.telemetry = undefined;
		this.notices = [];
		this.popups.reset();
		this.bar.resetBranch();
		if (session) {
			// 首次绑定沿用加载期间的输入，切换会话时新编辑器本身就是空的。
			const draft = this.drafts.get(draftFrom ?? session.id);
			if (draft) this.composer.draft = { text: draft.text, images: [...draft.images] };
			this.drafts.delete(session.id);
		}
		this.setFocus(this.composer);
		this.resetTextSelection();
		this.transcript.scrollToEnd();
	}

	private accept(event: HostEvent) {
		this.side.accept(event);
		switch (event.type) {
			case "selected": return this.select(event);
			case "stream": {
				const snapshot = this.snapshot;
				if (snapshot?.sessionId === event.sessionId) this.history = { ...snapshot, streamingMessage: event.value };
				return;
			}
			case "snapshot": case "offlineHistory": {
				const previous = this.snapshot;
				if (!this.history && event.type === "snapshot" && event.value) {
					for (const item of event.value.inputHistory) this.composer.addToHistory(item);
				}
				this.history = event.value;
				const next = this.snapshot;
				if (!next) this.bar.resetBranch();
				else if (!previous || previous.running && !next.running || previous.bashCommand !== null && next.bashCommand === null) {
					void this.bar.refreshBranch();
					if (this.panel === "open") this.side.refreshFiles();
				}
				if (!this.stopped) this.composer.update();
				return this.popups.update();
			}
			case "editor": return this.writeDraft(event.sessionId, event.text, event.mode, event.images);
			case "sessionStats":
				if (event.sessionId === this.sessionId) this.stats = event.value;
				return;
			case "sessionsDeleted": for (const id of event.ids) this.drafts.delete(id); return;
			case "notices": this.notices = event.value; return;
			case "telemetry":
				if (event.sessionId === this.sessionId) this.telemetry = event.value;
				return;
			case "dialogs": return this.popups.updateDialog(event.value[0]);
			case "auth": return this.popups.updateAuth(event.value);
			case "feedback": return event.tone === "error" ? this.error(event.message) : this.flash(line(event.message));
			case "sessionAttention":
				return this.flash(line(`${event.value.kind === "approval" ? "等待审批" : "已完成"}  ${event.value.name || event.value.firstMessage}`));
		}
	}

	readonly error = (error: unknown) => {
		if (!this.client.closed) this.popups.error(error);
	};

	private get docked() { return this.panel === "open" && !this.side.floating; }

	private openPanel(tab: SidePanel["tab"]) {
		this.panel = "open";
		this.side.select(tab);
		this.setFocus(this.side);
		this.syncPanel();
		this.requestRender();
	}

	leavePanel(hide = false) {
		this.side.endSearch();
		if (hide || this.side.floating) this.panel = "closed";
		this.syncPanel();
		this.setFocus(this.composer);
		this.requestRender();
	}

	// 开关时同步挂载，确保同一批输入中的后续按键立即交给新焦点。
	private syncPanel() {
		const { side, terminal } = this;
		if (!side.floating && this.panel === "auto") this.panel = "open";
		if (this.panel !== "open" || !side.floating) {
			if (!this.floating) return;
			const focused = this.floating.isFocused();
			this.floating.hide();
			this.floating = undefined;
			if (focused && this.docked) this.setFocus(side);
			return;
		}
		if (this.hasOverlay()) return;
		this.floating = this.showOverlay(side, {
			get width() { return Math.min(overlayWidth(terminal.columns), side.preferredWidth); }, margin: 1,
		});
	}

	protected override doRender() {
		// pi-tui 通过请求重绘通知缩放和上层浮窗关闭。
		this.syncPanel();
		const report = this.popups.kind === "telemetry" ? "telemetry"
			: this.panel === "open" && this.side.tab === "stats" ? "sessionStats" : undefined;
		if (this.report !== report) {
			this.report = report;
			void this.requests.global.dispatch({ action: "observe", visible: true, ...(report && { report }) }).catch(this.error);
		}
		super.doRender();
	}

	protected override compositeOverlays(lines: string[], width: number, height: number) {
		// pi-tui 合成 HStack 时跳过整条 Kitty 图片行，补回同一行的停靠栏。
		if (this.docked) {
			for (const [row, value] of lines.entries()) {
				const side = this.side.dockedLines[row];
				if (side && value.includes("\x1b_G")) lines[row] = sliceByColumn(value, 0, width - visibleWidth(side), true) + side;
			}
		}
		return super.compositeOverlays(this.hasOverlay() ? lines.map(this.theme.backdrop) : lines, width, height);
	}

	protected override dispatchMouseToOverlay(event: TuiMouseEvent) {
		const bounds = this.popups.kind ? this.popups.bounds : this.floating?.getBounds();
		if (!bounds || event.x >= bounds.col && event.x < bounds.col + bounds.width && event.y >= bounds.row && event.y < bounds.row + bounds.height) {
			return super.dispatchMouseToOverlay(event);
		}
		if (event.type === "press" && event.button === "left" && !this.popups.handleOutsidePress()) this.leavePanel();
		// 浮窗外的点击不能同时触发底层操作。
		return { hit: true, result: { handled: true as const, target: { component: this, originX: 0, originY: 0, width: event.width, height: event.height } } };
	}

	private shortcut(data: string) {
		const last = this.lastPress;
		this.lastPress = undefined;
		const { composer, side, snapshot } = this;
		if (this.popups.kind || !composer.focused && !side.focused) return false;
		// 旧终端的 ESC p 同时匹配 Alt+↑，优先作为反向切换模型。
		const key = matchesKey(data, "alt+p") ? "alt+p" : parseKey(data);
		if ((key === "ctrl+c" || key === "ctrl+x") && this.hasActiveSelection()) {
			void this.copyActiveSelectionToClipboard();
			this.resetTextSelection();
		} else if (key === "ctrl+c") {
			if (isKeyRepeat(data)) return true;
			if (side.focused) this.leavePanel();
			else if (snapshot?.running) this.activate("abort");
			else if (last?.key === key && Date.now() - last.time < 1000) this.quit();
			else {
				composer.clipboard.cancel();
				composer.draft = { text: "", images: [] };
				this.lastPress = { key, time: Date.now() };
				this.flash("再按 Ctrl+C 退出", 1000);
			}
		} else if (key === "f1") this.activate("help");
		else if (key === "ctrl+b") this.activate("panel");
		else if (key === "ctrl+o") this.flash(this.transcript.toggleTools() ? "已展开工具输出" : "已收起工具输出");
		else if (key === "ctrl+t") this.flash(this.transcript.toggleThinking() ? "已显示思考" : "已隐藏思考");
		else if (key === "ctrl+l") this.activate("model");
		else if (key === "f6" || key === "shift+f6") {
			if (side.focused) this.leavePanel();
			else this.openPanel(side.tab);
		} else if (side.focused) {
			if (!side.acceptsSearchInput(key) && (decodePrintableKey(data) || data.startsWith("\x1b[200~") || /^[^\x00-\x1f\x7f]+$/.test(data))) this.leavePanel();
			return false;
		} else if (key === "ctrl+d" && !composer.getText() && !composer.images.length && !composer.clipboard.pending) this.quit();
		else if (key === "ctrl+x" && snapshot) {
			this.activate("copy");
		} else if (snapshot && (key === "ctrl+p" || key === "shift+ctrl+p" || key === "alt+p")) {
			const model = cycleModel(snapshot, key === "ctrl+p" ? 1 : -1);
			if (model) this.send({ action: "model", provider: model.provider, id: model.id });
			else this.flash("没有其他可切换的模型");
		} else if (key === "shift+tab") {
			const level = cycleThinking(snapshot);
			if (level) this.send({ action: "thinking", level });
			else this.flash("当前模型没有其他思考级别");
		} else if (key === "ctrl+r") this.activate("history");
		else if (key === "alt+up" || key === "alt+q") this.activate("restore");
		else if (key === "escape" && !composer.isShowingAutocomplete()) {
			if (isKeyRepeat(data)) return true;
			const { text, shell } = composer.input;
			if (composer.clipboard.pending) composer.clipboard.cancel();
			else if (snapshot?.running) this.activate(interruptAction(snapshot));
			else if (shell) composer.setText("");
			else if (!text && !composer.images.length) {
				if (last?.key === key && Date.now() - last.time < 500) this.openPanel("tree");
				else this.lastPress = { key, time: Date.now() };
			}
		} else return false;
		return true;
	}
}
