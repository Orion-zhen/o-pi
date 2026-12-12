import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
	HStack, TuiAltScreen, VStack, decodePrintableKey, isKeyRelease, isKeyRepeat, matchesKey, parseKey, sliceByColumn, visibleWidth,
	type OverlayHandle, type Terminal, type TerminalColors, type TuiMouseEvent, type TuiStopOptions,
} from "@earendil-works/pi-tui";
import type { GuiClient } from "../../gui/host/client.ts";
import type { GuiAction } from "../../gui/shared/protocol/actions.ts";
import type { GuiNotice, GuiOfflineHistory, GuiSnapshot } from "../../gui/shared/protocol/state.ts";
import { GuiReceiver, type GuiFrameEvent } from "../../gui/shared/protocol/sync.ts";
import type { StatsSnapshot } from "../../harness/observability/stats/types.ts";
import { cycleModel, cycleThinking, matchModel } from "../commands/models.ts";
import { Composer } from "../composer/composer.ts";
import { Popups } from "../overlays/popups.ts";
import { SidePanel } from "../sidebar/side-panel.ts";
import { Transcript } from "../transcript/transcript.ts";
import { overlayWidth } from "../ui/popup.ts";
import { line, Theme } from "../ui/theme.ts";
import { TopBar } from "./top-bar.ts";
import { welcome } from "./welcome.ts";

const dockWidth = 100;
type Selection = Extract<GuiFrameEvent, { type: "selected" }>;
export type Action = "sessions" | "stats" | "panel" | "file" | "history" | "restore" | "abort" | "help" | "model" | "tools" | "thinking";

export class Workbench extends TuiAltScreen {
	readonly theme = new Theme();
	readonly popups = new Popups(this);
	private readonly side = new SidePanel(this);
	private readonly bar = new TopBar(this);
	private readonly transcript = new Transcript(this);
	private readonly main: VStack;
	private composer = new Composer(this);
	private sideOpen: boolean | undefined;
	private floating: OverlayHandle | undefined;
	private lastPress: { key: "escape" | "ctrl+c"; time: number } | undefined;

	session: Selection["session"] = null;
	history: GuiSnapshot | GuiOfflineHistory | null = null;
	stats: StatsSnapshot | undefined;
	notices: GuiNotice[] = [];
	private readonly drafts = new Map<string, string>();

	constructor(terminal: Terminal, readonly client: GuiClient, private quit: () => void) {
		super(terminal, true, undefined, { mouse: true, wheelScrollLines: "auto", scrollToEndIndicator: () => this.theme.selected(" ↓ 最新 ") });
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
			{ component: this.side, basis: 36, grow: 1, maxSize: 56, visible: () => !!this.sideOpen && !this.side.floating },
		]));
		this.setFocus(this.composer);
		this.onTerminalColorSchemeChange(() => this.refreshTheme());
		this.addInputListener(data => {
			if (isKeyRelease(data) || !this.shortcut(data)) return;
			this.requestRender();
			return { consume: true };
		});
		const receiver = new GuiReceiver();
		const connection = this.client.connect(delivery => {
			if (delivery.kind !== "frame") return;
			for (const wire of delivery.events) this.accept(receiver.accept(wire));
			connection.acknowledge(delivery.id);
			this.requestRender();
		});
		connection.attend({ focused: true, destination: null });
	}

	get sessionId() { return this.session?.id ?? null; }

	get snapshot() {
		return this.history && "canSubmit" in this.history ? this.history : null;
	}

	get busy() { return Boolean(this.snapshot?.running || this.snapshot?.compacting); }

	override start() {
		super.start();
		this.setTerminalColorSchemeNotifications(true);
		this.refreshTheme();
		this.composer.update();
	}

	protected override beforeTerminalStop(options: TuiStopOptions) {
		this.composer.stop();
		super.beforeTerminalStop(options);
	}

	private refreshTheme() {
		const apply = ({ background }: TerminalColors) => {
			if (!background || this.stopped) return;
			this.theme.update(background);
			this.invalidate();
			this.requestRender();
		};
		void this.queryTerminalColors({ timeoutMs: 200, onLateReply: apply }).then(apply);
	}

	readonly activate = (name: Action) => {
		switch (name) {
			case "abort": return this.send({ action: "abort" });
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
			case "panel": return this.sideOpen ? this.leavePanel(true) : this.openPanel(this.side.tab);
			case "stats": case "sessions": return this.openPanel(name);
			default: return this.popups.menu({ kind: name });
		}
	};

	readonly send = async (...actions: GuiAction[]) => {
		const id = this.sessionId;
		for (const action of actions) {
			try { await this.client.dispatch(action, id); }
			catch (error) {
				if (action.action === "prompt" && id) this.prependDraft(id, action.text);
				return this.error(error);
			}
		}
	};

	submit(text: string, behavior: "steer" | "followUp") {
		if (!text) return;
		if (text === "/scoped-models") return this.popups.menu({ kind: "scoped-models" });
		if (text.startsWith("/model ")) {
			const query = text.slice(7).trim();
			const match = matchModel(this.snapshot?.models ?? [], query);
			if (match) return this.send({ action: "model", provider: match.provider, id: match.id });
			return this.popups.menu({ kind: "model", query });
		}
		if (text === "/thinking") return this.activate("thinking");
		if (text === "/panel") return this.activate("panel");
		if (text === "/quit") return this.quit();
		if (!this.snapshot?.canSubmit) {
			this.composer.setText(text);
			return this.flash("当前会话暂时无法发送");
		}
		if (/^\/export(?:\s|$)/.test(text) && text !== "/export jsonl") return this.flash("终端请使用 /export jsonl 导出会话");
		this.composer.addToHistory(text);
		this.transcript.scrollToEnd();
		this.send({ action: "prompt", text, behavior, images: [], files: [] });
	}

	navigate(action: Extract<GuiAction, { action: "new" | "openSession" | "navigate" | "fork" }>) {
		this.leavePanel();
		this.send(action);
	}

	readonly insert = (text: string) => {
		this.leavePanel();
		this.composer.insertTextAtCursor(text);
	};

	// 取回排队消息或从分支回到旧提问时，保留等待期间输入的内容。
	private prependDraft(id: string, text: string) {
		const current = id === this.sessionId;
		const draft = current ? this.composer.getExpandedText() : this.drafts.get(id);
		const value = draft ? text + "\n\n" + draft : text;
		if (current) this.composer.setText(value);
		else this.drafts.set(id, value);
	}

	private select({ session, draftFrom }: Selection) {
		if (this.session) {
			this.drafts.set(this.session.id, this.composer.getExpandedText());
			// 取消旧补全，替换编辑器以隔离撤销记录和粘贴缓冲区。
			this.composer.stop();
			this.composer.setText("");
			this.main.removeChild(this.composer);
			this.composer = new Composer(this);
			this.main.addChild(this.composer);
		}
		if (this.session?.id !== session?.id) this.transcript.reset();
		this.session = session;
		this.history = null;
		this.stats = undefined;
		this.notices = [];
		this.popups.reset();
		this.bar.update(null);
		const source = draftFrom ?? session?.id;
		this.composer.setText(source ? this.drafts.get(source) ?? "" : "");
		this.setFocus(this.composer);
		this.resetTextSelection();
		this.transcript.scrollToEnd();
	}

	private accept(event: GuiFrameEvent) {
		this.side.accept(event);
		switch (event.type) {
			case "selected": return this.select(event);
			case "snapshot": case "offlineHistory": {
				const previous = this.snapshot;
				if (!this.history && event.type === "snapshot" && event.value) {
					for (const item of event.value.history) this.composer.addToHistory(item);
				}
				this.history = event.value;
				this.bar.update(previous);
				if (!this.stopped) this.composer.update();
				return this.popups.update(previous);
			}
			case "editor": return this.prependDraft(event.sessionId, event.text);
			case "sessionStats":
				if (event.sessionId === this.sessionId) this.stats = event.value;
				return;
			case "sessionsDeleted": for (const id of event.ids) this.drafts.delete(id); return;
			case "notices": this.notices = event.value; return;
			case "panel": {
				const { panel } = event;
				if (panel.kind === "sessions") return this.openPanel("sessions");
				if (panel.kind !== "lastReply") return this.popups.menu(panel);
				if (!panel.text) return this.flash("暂无回复");
				this.terminal.write(`\x1b]52;c;${Buffer.from(panel.text).toString("base64")}\x07`);
				return this.flash("已请求终端复制最后回复");
			}
			case "sessionTab": return this.openPanel(event.tab);
			case "dialogs": return this.popups.updateDialog(event.value[0]);
			case "auth": return this.popups.updateAuth(event.value);
			case "download": {
				const file = resolve(event.name);
				return void writeFile(file, event.content, { flag: "wx" }).then(() => this.flash(`已导出 ${file}`)).catch(this.error);
			}
			case "feedback": return event.tone === "error" ? this.error(event.message) : this.flash(line(event.message));
			case "sessionAttention":
				return this.flash(line(`${event.value.kind === "approval" ? "等待审批" : "已完成"}  ${event.value.name || event.value.firstMessage}`));
			case "close": return this.quit();
		}
	}

	readonly error = (error: unknown) => {
		if (!this.client.closed) this.popups.error(error);
	};

	private openPanel(tab: SidePanel["tab"]) {
		this.sideOpen = true;
		this.side.select(tab);
		if (this.terminal.columns >= dockWidth) this.setFocus(this.side);
		this.requestRender();
	}

	leavePanel(hide = false) {
		this.side.endSearch();
		if (hide || this.side.floating) this.sideOpen = false;
		// 立即移除浮窗，避免同一批输入的后续按键被 pi-tui 转回浮窗。
		this.floating?.hide();
		this.floating = undefined;
		this.setFocus(this.composer);
		this.requestRender();
	}

	protected override doRender() {
		// 窄屏首次启动时收起侧栏，缩放时保留已打开的页签。
		const { side, terminal } = this;
		side.floating = terminal.columns < dockWidth;
		if (!side.floating) this.sideOpen ??= true;
		if (side.floating && this.sideOpen) {
			if (!this.hasOverlay()) this.floating = this.showOverlay(side, {
				get width() { return Math.min(overlayWidth(terminal.columns), side.preferredWidth); }, margin: 1,
			});
		} else if (this.floating) {
			this.floating.hide();
			this.floating = undefined;
		}
		super.doRender();
	}

	protected override compositeOverlays(lines: string[], width: number, height: number) {
		// pi-tui 合成 HStack 时跳过整条 Kitty 图片行，补回同一行的停靠栏。
		if (this.sideOpen && !this.side.floating) {
			for (const [row, value] of lines.entries()) {
				const side = this.side.dockedLines[row];
				if (side && value.includes("\x1b_G")) lines[row] = sliceByColumn(value, 0, width - visibleWidth(side), true) + side;
			}
		}
		return super.compositeOverlays(this.hasOverlay() ? lines.map(this.theme.backdrop) : lines, width, height);
	}

	protected override dispatchMouseToOverlay(event: TuiMouseEvent) {
		const bounds = (this.popups.handle ?? this.floating)?.getBounds();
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
		if (this.popups.handle || !composer.focused && !side.focused) return false;
		// 旧终端的 ESC p 同时匹配 Alt+↑，优先作为反向切换模型。
		const key = matchesKey(data, "alt+p") ? "alt+p" : parseKey(data);
		if ((key === "ctrl+c" || key === "ctrl+x") && this.hasActiveSelection()) {
			void this.copyActiveSelectionToClipboard();
			this.resetTextSelection();
		} else if (key === "ctrl+c") {
			if (isKeyRepeat(data)) return true;
			if (side.focused) this.leavePanel();
			else if (this.busy) this.activate("abort");
			else if (last?.key === key && Date.now() - last.time < 1000) this.quit();
			else {
				composer.setText("");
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
		} else if (key === "ctrl+d" && !composer.getText()) this.quit();
		else if (key === "ctrl+x" && snapshot) {
			void this.client.dispatch({ action: "prompt", text: "/copy", behavior: "steer", images: [], files: [] }, this.sessionId).catch(this.error);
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
			const draft = composer.getText().trim();
			if (this.busy) this.activate("abort");
			else if (draft.startsWith("!")) composer.setText("");
			else if (!draft && !isKeyRepeat(data)) {
				if (last?.key === key && Date.now() - last.time < 500) this.openPanel("tree");
				else this.lastPress = { key, time: Date.now() };
			}
		} else return false;
		return true;
	}
}
