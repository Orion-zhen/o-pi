import { Editor, Loader, matchesKey, truncateToWidth, visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { SessionSnapshot } from "../../protocol/session-snapshot.ts";
import type { PromptInput } from "../../protocol/session-actions.ts";
import { parseShellCommand } from "../../harness/context/commands.ts";
import { commandUsage, draftCommand } from "../../client/draft.ts";
import { interruptAction } from "../../client/interrupt.ts";
import { toolStatus } from "../../client/tool-status.ts";
import { isLocal } from "../commands/catalog.ts";
import { cycleModel, cycleThinking } from "../commands/models.ts";
import { ButtonRow } from "../ui/button-row.ts";
import { contextIcon, line, toolIcons } from "../ui/theme.ts";
import type { Action, Workbench } from "../workbench/workbench.ts";
import { Completion } from "./completion.ts";

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const tokens = (n: number) => compact.format(n).replace("K", "k");

function activity({ compacting, retrying, bashCommand, liveTools, streamingMessage, pausing }: SessionSnapshot) {
	if (pausing) return "暂停中";
	if (compacting) {
		const { kind, retry } = compacting;
		const label = kind === "branchSummary" ? "总结分支" : "压缩上下文";
		if (!retry) return label;
		const delay = retry.retryAt && Math.ceil((retry.retryAt - Date.now()) / 1000);
		return label + ` 重试 ${retry.attempt}/${retry.maxAttempts}` + (delay && delay > 0 ? ` · ${delay}s` : "");
	}
	if (retrying) return "重试中";
	if (bashCommand !== null) return "执行命令";
	const tools = liveTools.filter(tool => tool.isError === undefined).length;
	if (tools) return `执行工具 ×${tools}`;
	if (streamingMessage?.role === "assistant" && streamingMessage.content.at(-1)?.type === "thinking") return "思考中";
	return "生成中";
}

class Progress extends Loader {
	constructor(private workbench: Workbench) {
		super(workbench, workbench.theme.accent, workbench.theme.muted, "");
	}

	private readonly started = performance.now();

	status(snapshot: SessionSnapshot, width: number) {
		const spinner = this.getRenderedIndicator();
		const label = activity(snapshot);
		const elapsed = Math.floor((performance.now() - this.started) / 1000);
		const stop = interruptAction(snapshot) === "pause" ? "Esc 暂停" : "Esc 停止";
		for (const text of [`${label}  ${elapsed}s  ${stop}`, `${label}  ${stop}`, stop]) {
			if (visibleWidth(text) + 2 <= width) return spinner + " " + this.workbench.theme.muted(text);
		}
		return spinner;
	}
}

export type Draft = Pick<PromptInput, "text" | "images">;

export class Composer extends Editor {
	images: Draft["images"] = [];
	private imageButtons: ButtonRow<number> | undefined;
	private loader: Progress | undefined;
	private statusWidth = 0;
	private listWidth = 0;
	private footerRow = 0;
	private buttons: ButtonRow<Action> | undefined;
	private readonly completion: Completion;
	private followUp = false;

	constructor(private ui: Workbench) {
		super(ui, { borderColor: ui.theme.rule, selectList: ui.theme.listTheme(() => this.listWidth) });
		this.completion = new Completion(ui);
		this.setAutocompleteProvider(this.completion);
		this.onSubmit = text => ui.submit(text, this.followUp ? "followUp" : "steer");
	}

	private get input() {
		const text = this.getExpandedText().trim();
		return { text, shell: parseShellCommand(text) };
	}

	get draft(): Draft {
		return { text: this.getExpandedText(), images: this.images };
	}

	set draft({ text, images }: Draft) {
		this.setText(text);
		this.images = [...images];
	}

	clear() {
		this.ui.clipboard.cancel();
		this.draft = { text: "", images: [] };
	}

	dispose() {
		this.stop();
		// setText 同时取消编辑器的补全请求。
		this.clear();
	}

	shortcut(key: string | undefined) {
		const { snapshot, activate, send } = this.ui;
		if (key === "ctrl+d" && !this.getText() && !this.images.length && !this.ui.clipboard.pending) activate("quit");
		else if (key === "ctrl+x" && snapshot) activate("copy");
		else if (key === "ctrl+r") activate("history");
		else if (key === "alt+up" || key === "alt+q") activate("restore");
		else if (snapshot && (key === "ctrl+p" || key === "shift+ctrl+p" || key === "alt+p")) {
			const model = cycleModel(snapshot, key === "ctrl+p" ? 1 : -1);
			if (model) send({ action: "model", provider: model.provider, id: model.id });
			else this.ui.flash("没有其他可切换的模型");
		} else if (key === "shift+tab") {
			const level = cycleThinking(snapshot);
			if (level) send({ action: "thinking", level });
			else this.ui.flash("当前模型没有其他思考级别");
		} else return false;
		return true;
	}

	handleEscape() {
		const { snapshot, activate } = this.ui;
		if (this.ui.clipboard.pending) this.ui.clipboard.cancel();
		else if (snapshot?.running) activate(interruptAction(snapshot));
		else {
			const { text, shell } = this.input;
			if (!text && !this.images.length) return false;
			if (shell) this.setText("");
		}
		return true;
	}

	override handleInput(data: string) {
		if (matchesKey(data, "ctrl+v")) {
			return this.ui.clipboard.start();
		}
		if (this.images.length && matchesKey(data, "backspace")) {
			const { line, col } = this.getCursor();
			if (!line && !col) {
				this.images.pop();
				return;
			}
		}
		this.disableSubmit = this.ui.clipboard.pending;
		// 让 Editor 统一处理候选确认、长粘贴展开与提交后的撤销栈清理。
		this.followUp = matchesKey(data, "alt+enter") || matchesKey(data, "ctrl+q");
		const key = this.followUp ? "\r" : data;
		if (this.isShowingAutocomplete() && (matchesKey(key, "tab") || matchesKey(key, "enter"))) {
			const { line, col } = this.getCursor();
			const text = this.getText();
			// 关闭旧候选，让 Tab 重新查询、回车按原文提交。/model 回车始终搜索原文。
			if (!this.completion.matches(text, line, col) || (text.startsWith("/model ") && matchesKey(key, "enter"))) {
				super.handleInput("\x1b");
			}
		}
		super.handleInput(key);
	}

	startReference(reference?: string) {
		const { line, col } = this.getCursor();
		const space = /\S$/.test(this.getLines()[line]?.slice(0, col) ?? "");
		if (reference) return this.insertTextAtCursor((space ? " " : "") + reference);
		if (space) this.insertTextAtCursor(" ");
		this.handleInput("@");
	}

	update() {
		if (!this.ui.snapshot?.running) return this.stop();
		this.loader ??= new Progress(this.ui);
	}

	private stop() {
		this.loader?.stop();
		this.loader = undefined;
	}

	protected override renderTopBorder(width: number, hidden: number) {
		const { snapshot, theme } = this.ui;
		const { shell } = this.input;
		const mode = shell ? "shell" : snapshot?.thinking ?? "off";
		this.borderColor = this.focused ? theme.editor[mode] : theme.rule;
		const { loader, borderColor } = this;
		if (!loader || !snapshot) {
			if (hidden || !shell) return super.renderTopBorder(width, hidden);
			const label = shell.excludeFromContext ? "!! 结果不计入上下文" : "! 结果计入上下文";
			const room = width - visibleWidth(label) - 4;
			return room > 0 ? borderColor("── " + label + " " + "─".repeat(room)) : super.renderTopBorder(width, hidden);
		}
		const overflow = hidden ? ` ↑ ${hidden} ` : "";
		const room = width - 5 - visibleWidth(overflow);
		if (room < 1) return super.renderTopBorder(width, hidden);
		const status = loader.status(snapshot, room);
		this.statusWidth = visibleWidth(status);
		const hint = " Alt+Enter 跟进 ";
		const tail = overflow || (snapshot.streaming && snapshot.canSubmit && room - this.statusWidth >= visibleWidth(hint) ? hint : "");
		const rule = "─".repeat(width - this.statusWidth - 5 - visibleWidth(tail));
		return borderColor("── ") + status + borderColor(" " + rule) + this.ui.theme.muted(tail) + borderColor("─");
	}

	// 底栏排在补全列表之后，保持编辑器和候选项的原生鼠标坐标。
	private footer(width: number) {
		const { muted, danger, warning, accent, teal } = this.ui.theme;
		const { snapshot } = this.ui;
		const model = snapshot?.model;
		const level = snapshot?.model ? ":" + snapshot.thinking : "";
		const space = width - level.length - 1;
		let label = model ? line(model.provider + "/" + model.id) : "选择模型";
		const row = new ButtonRow<Action>(space - 2);
		this.buttons = row;
		if (snapshot) {
			const { codemode, mcpEnabled, toolCount } = toolStatus(snapshot);
			const icon = codemode ? toolIcons.codemode : mcpEnabled ? toolIcons.mcp : toolIcons.normal;
			const percent = snapshot.context?.percent;
			const alert = percent == null || percent < 75 ? undefined : percent < 90 ? warning : danger;
			const queued = snapshot.queue.steering.length + snapshot.queue.followUp.length;
			// 常用入口至少为模型名留五列，额外统计只用完整模型名之外的空白。
			row.add(teal(icon) + muted(` ${toolCount}`), "tools", 5);
			const capacity = snapshot.context?.contextWindow;
			const context = (alert ?? accent)(contextIcon) + (alert ?? muted)(percent == null ? " —" : ` ${percent.toFixed(1)}%`);
			const reserve = visibleWidth(label);
			const size = capacity ? "/" + tokens(capacity) : "";
			const queue = queued ? "排队 " + queued : "";
			const fits = row.width + visibleWidth(context + size + (queue && "   " + queue)) + 5 + reserve <= space;
			row.add(context + (fits ? muted(size) : ""), "stats", 5);
			if (queue) row.add(warning(queue), "restore", 5);
			const usage = snapshot.stats;
			if (usage.inputTokens || usage.outputTokens) {
				row.add(muted(`↑${tokens(usage.inputTokens)} ↓${tokens(usage.outputTokens)}`), "stats", reserve);
			}
			if (usage.cacheReadTokens) row.add(muted("R" + tokens(usage.cacheReadTokens)), "stats", reserve);
			if (usage.cacheWriteTokens) row.add(muted("W" + tokens(usage.cacheWriteTokens)), "stats", reserve);
			if (usage.cacheReadTokens && usage.latestHitRate !== undefined) row.add(muted(`命中 ${usage.latestHitRate.toFixed(1)}%`), "stats", reserve);
			if (usage.costUsd !== undefined) row.add(muted((usage.costFromProvider ? "$" : "~$") + usage.costUsd.toFixed(3)), "stats", reserve);
		}
		const available = Math.max(1, space - row.width - (row.width ? 2 : 0));
		if (model && visibleWidth(label) > available) label = line(model.id);
		const id = truncateToWidth(label, available, "…");
		row.append(muted(id), "model", Math.max(0, space - row.width - visibleWidth(id)));
		if (level) row.append(muted(level), "thinking");
		return truncateToWidth(row.text + " ", width, "");
	}

	private imageRow(width: number) {
		const row = new ButtonRow<number>(width, 1);
		this.imageButtons = row;
		const pending = this.ui.clipboard.pending ? "读取图片…" : "";
		let room = width - (pending ? visibleWidth(pending) + 1 : 0);
		let start = this.images.length;
		while (start > 0) {
			const size = visibleWidth(`[图片 ${start}]`);
			if (size > room) break;
			room -= size + 1;
			start--;
		}
		for (let i = start; i < this.images.length; i++) {
			row.add(this.ui.theme.accent(`[图片 ${i + 1}]`), i);
		}
		if (pending) row.add(this.ui.theme.muted(pending));
		return row.text || truncateToWidth(pending || `图片 ×${this.images.length}`, width);
	}

	override render(width: number) {
		this.statusWidth = 0;
		this.imageButtons = undefined;
		this.buttons = undefined;
		if (width < 6) return ["…"];
		this.listWidth = width;
		const rows = super.render(width);
		const { snapshot, theme } = this.ui;
		const command = snapshot && draftCommand(this.getText(), snapshot.commands);
		if (command?.argumentHint && !isLocal(command.name)) {
			rows.push(theme.muted(truncateToWidth("  " + line(commandUsage(command)), width, "…")));
		}
		if (this.images.length || this.ui.clipboard.pending) rows.push(this.imageRow(width));
		this.footerRow = rows.length;
		rows.push(this.footer(width));
		return rows;
	}

	override handleMouse(event: TuiMouseEvent) {
		const { x, y, button, type } = event;
		if (button === "left" && (type === "click" || type === "press")) {
			if (y === this.footerRow - 1 && this.imageButtons) {
				const index = this.imageButtons.at(x);
				if (type === "click" && index !== undefined) this.images.splice(index, 1);
				return { handled: true };
			}
			let action: Action | undefined;
			if (y === 0 && x >= 3 && x < 3 + this.statusWidth && this.ui.snapshot?.running) action = interruptAction(this.ui.snapshot);
			if (y === this.footerRow) action = this.buttons?.at(x);
			if (action) {
				if (type === "click") this.ui.activate(action);
				return { handled: true };
			}
		}
		return super.handleMouse(event);
	}
}
