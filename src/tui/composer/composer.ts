import { Editor, Loader, matchesKey, truncateToWidth, visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { SessionSnapshot } from "../../harness/runtime/presentation/protocol/state.ts";
import { toolStatus } from "../../harness/runtime/presentation/tool-status.ts";
import { ButtonRow } from "../ui/button-row.ts";
import { contextIcon, line, toolIcons } from "../ui/theme.ts";
import type { Action, Workbench } from "../workbench/workbench.ts";
import { Completion } from "./completion.ts";

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const tokens = (n: number) => compact.format(n).replace("K", "k");

function activity({ compacting, retrying, bashCommand, liveTools, streamingMessage }: SessionSnapshot) {
	if (compacting) {
		const { kind, retry } = compacting;
		const label = kind === "branchSummary" ? "总结分支" : "压缩上下文";
		if (!retry) return label;
		const delay = retry.retryAt && Math.ceil((retry.retryAt - Date.now()) / 1000);
		return label + ` 重试 ${retry.attempt}/${retry.maxAttempts}` + (delay && delay > 0 ? ` · ${delay}s` : "");
	}
	if (retrying) return "重试中";
	if (bashCommand !== null) return "执行命令";
	const tools = liveTools.filter(tool => !tool.completion).length;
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
		const stop = "Esc 停止";
		for (const text of [`${label}  ${elapsed}s  ${stop}`, `${label}  ${stop}`, stop]) {
			if (visibleWidth(text) + 2 <= width) return spinner + " " + this.workbench.theme.muted(text);
		}
		return spinner;
	}
}

export class Composer extends Editor {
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

	override handleInput(data: string) {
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

	startReference() {
		const { line, col } = this.getCursor();
		if (/\S$/.test(this.getLines()[line]?.slice(0, col) ?? "")) this.insertTextAtCursor(" ");
		this.handleInput("@");
	}

	update() {
		if (!this.ui.busy) return this.stop();
		this.loader ??= new Progress(this.ui);
	}

	stop() {
		this.loader?.stop();
		this.loader = undefined;
	}

	protected override renderTopBorder(width: number, hidden: number) {
		this.statusWidth = 0;
		const { loader, borderColor } = this;
		const { snapshot } = this.ui;
		if (!loader || !snapshot) {
			const text = this.getText().trimStart();
			if (hidden || !text.startsWith("!")) return super.renderTopBorder(width, hidden);
			const label = text.startsWith("!!") ? "!! 结果不计入上下文" : "! 结果计入上下文";
			const room = width - visibleWidth(label) - 4;
			return room > 0 ? borderColor("── " + label + " " + "─".repeat(room)) : super.renderTopBorder(width, hidden);
		}
		const overflow = hidden ? ` ↑ ${hidden} ` : "";
		const room = width - 5 - visibleWidth(overflow);
		if (room < 1) return super.renderTopBorder(width, hidden);
		const status = loader.status(snapshot, room);
		this.statusWidth = visibleWidth(status);
		const hint = " Alt+Enter 跟进 ";
		const tail = overflow || (snapshot.streaming && room - this.statusWidth >= visibleWidth(hint) ? hint : "");
		const rule = "─".repeat(width - this.statusWidth - 5 - visibleWidth(tail));
		return borderColor("── ") + status + borderColor(" " + rule) + this.ui.theme.muted(tail) + borderColor("─");
	}

	// 底栏排在补全列表之后，保持编辑器和候选项的原生鼠标坐标。
	private footer(width: number) {
		const { muted, danger, warning, accent, teal } = this.ui.theme;
		const { snapshot, stats } = this.ui;
		const model = snapshot?.model;
		const level = model && snapshot ? ":" + snapshot.thinking : "";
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
			const capacity = snapshot.context?.contextWindow ?? model?.contextWindow;
			const context = (alert ?? accent)(contextIcon) + (alert ?? muted)(percent == null ? " —" : ` ${percent.toFixed(1)}%`);
			const reserve = visibleWidth(label);
			const size = capacity ? "/" + tokens(capacity) : "";
			const queue = queued ? "排队 " + queued : "";
			const fits = row.width + visibleWidth(context + size + (queue && "   " + queue)) + 5 + reserve <= space;
			row.add(context + (fits ? muted(size) : ""), "stats", 5);
			if (queue) row.add(warning(queue), "restore", 5);
			if (stats) {
				const { usage, cache } = stats;
				if (usage.inputTokens || usage.outputTokens) {
					row.add(muted(`↑${tokens(usage.inputTokens)} ↓${tokens(usage.outputTokens)}`), "stats", reserve);
				}
				if (usage.cacheReadTokens) row.add(muted("R" + tokens(usage.cacheReadTokens)), "stats", reserve);
				if (usage.cacheWriteTokens) row.add(muted("W" + tokens(usage.cacheWriteTokens)), "stats", reserve);
				if (usage.cacheReadTokens && cache.latestHitRate !== undefined) row.add(muted(`命中 ${cache.latestHitRate.toFixed(1)}%`), "stats", reserve);
				if (usage.costUsd) row.add(muted((usage.costFromProvider ? "$" : "~$") + usage.costUsd.toFixed(3)), "stats", reserve);
			}
		}
		const available = Math.max(1, space - row.width - (row.width ? 2 : 0));
		if (model && visibleWidth(label) > available) label = line(model.id);
		const id = truncateToWidth(label, available, "…");
		row.append(muted(id), "model", Math.max(0, space - row.width - visibleWidth(id)));
		if (level) row.append(muted(level), "thinking");
		return truncateToWidth(row.text + " ", width, "");
	}

	override render(width: number) {
		if (width < 6) return ["…"];
		this.listWidth = width;
		const mode = this.getText().trimStart().startsWith("!") ? "shell" : this.ui.snapshot?.thinking ?? "off";
		this.borderColor = this.focused ? this.ui.theme.editor[mode] : this.ui.theme.rule;
		const rows = super.render(width);
		this.footerRow = rows.length;
		rows.push(this.footer(width));
		return rows;
	}

	override handleMouse(event: TuiMouseEvent) {
		const { x, y, button, type } = event;
		if (button === "left" && (type === "click" || type === "press")) {
			let action: Action | undefined;
			if (y === 0 && x >= 3 && x < 3 + this.statusWidth) action = "abort";
			if (y === this.footerRow) action = this.buttons?.at(x);
			if (action) {
				if (type === "click") this.ui.activate(action);
				return { handled: true };
			}
		}
		return super.handleMouse(event);
	}
}
