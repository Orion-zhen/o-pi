import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, truncateToWidth, wrapTextWithAnsi, type Component, type TUI } from "@earendil-works/pi-tui";
import { borderedPanelContentWidth, renderBorderedPanel } from "../../components/scroll-viewer.ts";
import { buildApprovalContent, finishApprovalChoice, type ApprovalDisplayLine, type ApprovalLineStyle } from "../../../harness/approval/presentation.ts";
import {
	ALLOW_ONCE, ALLOW_SESSION, DENY_WITH_INSTRUCTION,
	type ApprovalChoice, type ApprovalOptions, type ReviewOpinion, type ReviewState,
} from "../../../harness/approval/dialog-types.ts";
import { answerForReview, type ApprovalAnswer, type ApprovalDialogOptions } from "../../../harness/approval/runtime/interaction.ts";
import type { ApprovalDecision, ApprovalRequest } from "../../../harness/approval/types.ts";
import { DialogTiming } from "../../../harness/approval/runtime/ai-review.ts";
import { requestSudoPassword } from "./sudo-password.ts";

const HEIGHT_RATIO = 0.9;
const FIXED_INNER_ROWS = 4;
type AskDecision = Extract<ApprovalDecision, { kind: "ask" }>;

type ApprovalDialogResult = ApprovalChoice | ReviewOpinion | undefined;

export async function openApprovalDialog(
	ui: Pick<ExtensionUIContext, "custom" | "input">,
	request: ApprovalRequest,
	decision: AskDecision,
	options: ApprovalOptions,
	dialogOptions: ApprovalDialogOptions,
	sudoToolCallId?: string,
): Promise<ApprovalAnswer> {
	if (dialogOptions.signal?.aborted) return { kind: "denied" };
	const result = await ui.custom<ApprovalDialogResult>(
		(tui, theme, _keybindings, done) => new ApprovalDialog(
			request, decision, options, tui, theme, done, dialogOptions,
		),
		{ overlay: true, overlayOptions: { anchor: "center", width: "90%", maxHeight: "90%" } },
	);
	if (typeof result === "object") return answerForReview(result);
	if (result === ALLOW_ONCE && sudoToolCallId !== undefined) return { kind: "approved", askpass: (retry, signal) => requestSudoPassword(ui, retry, signal) };
	return finishApprovalChoice(result, ui, dialogOptions);
}

/** 高度受限的审批面板，内容滚动与操作选择相互独立。 */
class ApprovalDialog implements Component {
	private selectedIndex = 0;
	private scrollTop = 0;
	private bodyHeight = 1;
	private renderedBodyLines = 0;
	private content: ApprovalDisplayLine[];
	private showEnvironment = false;
	private review?: ReviewState;
	private closed = false;
	private readonly timing: DialogTiming;
	private countdownTimer: ReturnType<typeof setInterval> | undefined;

	constructor(
		private readonly request: ApprovalRequest,
		private readonly decision: AskDecision,
		private readonly options: ApprovalOptions,
		private readonly tui: TUI,
		private readonly theme: Theme,
		private readonly done: (result: ApprovalDialogResult) => void,
		private readonly opts: ApprovalDialogOptions,
	) {
		this.content = buildApprovalContent(request, decision);
		this.timing = new DialogTiming(opts.timeout, this.cancel);
		opts.signal?.addEventListener("abort", this.cancel, { once: true });
		const redraw = () => tui.requestRender();
		if (this.timing.deadline !== null) this.countdownTimer = setInterval(redraw, 1000);
		if (opts.review) this.timing.startReview(opts.review, state => {
			this.review = state;
			if (state.kind === "ready" && state.end !== null) {
				clearInterval(this.countdownTimer);
				this.countdownTimer = setInterval(redraw, 250);
			}
			redraw();
		}, opinion => this.finish(opinion));
	}

	handleInput(data: string): void {
		if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) {
			this.finish(undefined);
			return;
		}
		if (matchesKey(data, Key.enter)) {
			this.finish(this.options[this.selectedIndex]);
			return;
		}
		if (data === "e" && "units" in this.request && this.request.detail.environment !== undefined) {
			this.showEnvironment = !this.showEnvironment;
			this.content = buildApprovalContent(this.request, this.decision, this.showEnvironment);
		} else if (matchesKey(data, Key.up)) this.selectBy(-1);
		else if (matchesKey(data, Key.down)) this.selectBy(1);
		else if (matchesKey(data, Key.pageUp)) this.scrollBy(-this.bodyHeight);
		else if (matchesKey(data, Key.pageDown)) this.scrollBy(this.bodyHeight);
		else if (matchesKey(data, Key.home)) this.scrollTop = 0;
		else if (matchesKey(data, Key.end)) this.scrollTop = Number.MAX_SAFE_INTEGER;
		else return;
		this.tui.requestRender();
	}

	render(width: number): string[] {
		const rowBudget = Math.max(1, Math.floor(this.tui.terminal.rows * HEIGHT_RATIO));
		const contentWidth = borderedPanelContentWidth(width);
		if (contentWidth < 1 || rowBudget < 8) return this.renderCompact(width, rowBudget);
		const body = [...(this.review ? [{ text: reviewLabel(this.review), style: "warning" as const }] : []), ...this.content].flatMap((line) =>
			wrapTextWithAnsi(line.text, contentWidth).map((text) => this.theme.fg(lineColor(line.style), text)));
		this.renderedBodyLines = body.length;
		const availableRows = rowBudget - 2 - FIXED_INNER_ROWS;
		const optionRows = Math.min(this.options.length, availableRows - 1);
		this.bodyHeight = Math.min(body.length, availableRows - optionRows);
		this.clampScroll();
		const bodyEnd = this.scrollTop + this.bodyHeight;
		return renderBorderedPanel([
			this.theme.fg("warning", this.theme.bold(`Approval required | ${this.request.tool}`)),
			this.theme.fg("muted", `Request details  ${this.scrollTop + 1}-${bodyEnd}/${this.renderedBodyLines}`),
			...body.slice(this.scrollTop, bodyEnd),
			this.theme.fg("text", "─".repeat(contentWidth)),
			...this.renderOptions(contentWidth, optionRows),
			this.theme.fg("dim", this.footer()),
		], width, this.theme);
	}

	invalidate(): void {}

	private readonly cancel = () => this.finish(undefined);
	private finish(result: ApprovalDialogResult): void {
		if (this.closed) return;
		this.dispose();
		this.done(result);
	}

	dispose(): void {
		this.closed = true;
		this.timing.stop();
		this.opts.signal?.removeEventListener("abort", this.cancel);
		clearInterval(this.countdownTimer);
	}

	private renderCompact(width: number, rowBudget: number): string[] {
		return [
			...(rowBudget > 1 ? [this.theme.fg("warning", this.theme.bold(`Approval required | ${this.request.tool}`))] : []),
			this.theme.fg("accent", `> ${this.options[this.selectedIndex]}`),
			...(this.review ? [this.theme.fg("warning", reviewLabel(this.review).replace(/\s+/gu, " "))] : []),
			this.theme.fg("dim", this.footer()),
		].slice(0, rowBudget).map((line) => truncateToWidth(line, width, ""));
	}

	private renderOptions(width: number, visibleRows: number): string[] {
		const start = Math.max(0, Math.min(this.selectedIndex - Math.floor(visibleRows / 2), this.options.length - visibleRows));
		return this.options.slice(start, start + visibleRows).map((option, offset) => {
			const selected = start + offset === this.selectedIndex;
			const description = width >= 64 ? ` - ${optionDescription(option)}` : "";
			const state = this.review;
			const suggested = state?.kind === "ready" && option === (state.decision === "allow" ? ALLOW_ONCE : "Deny");
			const line = truncateToWidth(`${selected ? "> " : "  "}${suggested ? "[AI] " : ""}${option}${description}`, width, "");
			if (suggested && state.end !== null) {
				const filled = Math.floor(Math.max(0, Math.min(1, (Date.now() - state.start) / (state.end - state.start))) * line.length);
				return this.theme.fg("accent", this.theme.bg("selectedBg", line.slice(0, filled)) + line.slice(filled));
			}
			return selected ? this.theme.bg("selectedBg", this.theme.fg("accent", this.theme.bold(line))) : line;
		});
	}

	private footer(): string {
		const position = `${this.selectedIndex + 1}/${this.options.length}`;
		const remaining = this.timing.deadline === null
			? "" : ` | timeout ${Math.max(0, Math.ceil((this.timing.deadline - Date.now()) / 1000))}s`;
		const env = "units" in this.request && this.request.detail.environment !== undefined ? "E show/hide values | " : "";
		return `${env}Up/Down choose ${position} | PgUp/PgDn scroll | Enter confirm | Esc deny${remaining}`;
	}

	private selectBy(delta: number): void {
		this.selectedIndex = (this.selectedIndex + delta + this.options.length) % this.options.length;
	}

	private scrollBy(delta: number): void {
		this.scrollTop = Math.max(0, this.scrollTop + delta);
		this.clampScroll();
	}

	private clampScroll(): void {
		this.scrollTop = Math.min(this.scrollTop, Math.max(0, this.renderedBodyLines - this.bodyHeight));
	}
}

function reviewLabel(review: ReviewState): string {
	return review.kind === "ready" ? `AI: ${review.decision} | ${review.reason}` : review.kind === "running" ? "AI: reviewing" : "AI: unavailable";
}

function lineColor(style: ApprovalLineStyle): Parameters<Theme["fg"]>[0] {
	if (style === "dim") return "dim";
	if (style === "added") return "toolDiffAdded";
	if (style === "removed") return "toolDiffRemoved";
	if (style === "warning") return "warning";
	return "toolOutput";
}

function optionDescription(option: ApprovalChoice): string {
	if (option === ALLOW_ONCE) return "run only this call";
	if (option === ALLOW_SESSION) return "remember exact sensitive units for this session";
	if (option === DENY_WITH_INSTRUCTION) return "block and tell the agent what to do instead";
	return "block this call";
}
