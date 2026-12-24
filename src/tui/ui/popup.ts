import {
	CURSOR_MARKER, Input, ScrollView, Text, parseKey, truncateToWidth, visibleWidth, type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { Workbench } from "../workbench/workbench.ts";
import { ButtonRow } from "./button-row.ts";
import { measure, type ChoiceMenu } from "./choices.ts";
import { bold, closeIcon, line, plain, type Theme } from "./theme.ts";

type PopupText = string | ((theme: Theme, width: number) => string);
interface PopupBase {
	title: string;
	preferredWidth?: number;
	text?: PopupText;
	cancel?(): void;
}

export type MenuContent = PopupBase & ChoiceMenu & { kind: "menu" };
type TextContent = PopupBase & { kind: "text"; text: PopupText };
type FieldContent = PopupBase & { kind: "field"; initial?: string; placeholder: string; secret?: boolean; submit(value: string): void };
export type PopupContent = MenuContent | TextContent | FieldContent;

// 为四周的会话内容留出空间，pi-tui 另保证至少一格外边距。
export const overlayWidth = (columns: number) => Math.round(columns * 0.86);
export const overlayHeight = (rows: number) => Math.min(rows - 2, Math.round(rows * 0.82));

export function popupInput(theme: Theme, placeholder: string, value = "") {
	const input = new Input({ prompt: "› ", placeholder: line(placeholder), placeholderStyle: theme.muted });
	input.setValue(line(value));
	return input;
}

function preferredWidth(content: PopupContent, theme: Theme) {
	if (content.preferredWidth !== undefined) return content.preferredWidth;
	const { title, text } = content;
	const body = typeof text === "function" ? text(theme, 68) : plain(text ?? "");
	const paragraph = body.split("\n").reduce((widest, row) => Math.max(widest, visibleWidth(row)), 0);
	const width = Math.max(42, visibleWidth(line(title)) + 10, paragraph + 4);
	if (content.kind === "text") return width;
	if (content.kind === "field") return Math.max(width, visibleWidth(content.initial ?? "") + 8, visibleWidth(content.placeholder) + 8);
	const { choices, search, hint, manage } = content;
	return Math.max(width, manage || hint ? 66 : 0, visibleWidth(search ?? "") + 8, visibleWidth(hint ?? "") + 6, measure(choices).width);
}

export class PopupFrame {
	private readonly text = new Text("", 0, 0);
	readonly body = new ScrollView(this.text);
	private preferred: number | undefined;
	private buttons: ButtonRow<string> | undefined;
	private scrollable = false;

	constructor(readonly ui: Workbench, private content: PopupContent, readonly close: () => void, private waitForDisplay: boolean) {
		if (typeof content.text === "string") this.text.setText(plain(content.text));
	}

	invalidate(content = this.content) {
		this.content = content;
		this.preferred = undefined;
		this.body.invalidate();
	}

	width(input?: Input) {
		const base = this.preferred ??= preferredWidth(this.content, this.ui.theme);
		const width = input ? Math.max(base, visibleWidth(input.getValue()) + 8) : base;
		return Math.min(overlayWidth(this.ui.terminal.columns), width);
	}

	readonly cancel = () => {
		this.close();
		this.content.cancel?.();
	};

	get tooSmall() { return this.ui.terminal.rows < 8 || this.ui.terminal.columns < 18; }

	// 宿主弹窗须先显示再接受确认，用户主动打开的菜单可立即筛选。
	handleKey(key: string | undefined) {
		if (this.tooSmall || this.waitForDisplay) return true;
		if (!this.scrollable) return false;
		if (key === "pageUp") this.body.scrollBy(-this.body.viewportHeight);
		else if (key === "pageDown") this.body.scrollBy(this.body.viewportHeight);
		else return false;
		return true;
	}

	handleMouse(event: TuiMouseEvent, view: { focused: boolean; handleInput(data: string): void }) {
		const { x, y, type, button, width, height } = event;
		// pi-tui 会把松开事件交给原组件，此时宿主可能已经替换了弹窗。
		if (!view.focused || this.tooSmall) return true;
		if (y === height - 1 && type !== "wheel") {
			const key = this.buttons?.at(x - 3);
			if (type === "click" && button === "left" && key) view.handleInput(key);
			return true;
		}
		if (y !== 0 || x < width - 4) return false;
		if (type === "click" && button === "left") this.cancel();
		return true;
	}

	layout(width: number) {
		const inner = width - 4;
		const { text } = this.content;
		if (typeof text === "function") this.text.setText(text(this.ui.theme, inner));
		const body = this.body.render(inner);
		const rows = overlayHeight(this.ui.terminal.rows);
		const inset = rows >= 16;
		const buttons = new ButtonRow<string>(width - 5, width < 50 ? 2 : 3);
		return { width, inner, body, rows, inset, buttons, available: rows - (inset ? 4 : 2) };
	}

	draw({ width, inner, body, inset, available, buttons }: ReturnType<PopupFrame["layout"]>, controls: string[], count = "", switcher = "") {
		this.waitForDisplay = false;
		const viewport = available - controls.length;
		this.body.updateLayout(body.length, viewport, () => this.ui.requestRender());
		this.scrollable = body.length > viewport;
		const { accent, muted, panel } = this.ui.theme;
		const room = width - 8 - visibleWidth(switcher);
		const label = truncateToWidth(bold(line(this.content.title)) + count, room, "…");
		const lines = [accent("╭─ ") + label + accent(" " + "─".repeat(room - visibleWidth(label))) + switcher + ` ${closeIcon} ` + accent("╮")];
		const add = (value = "") => lines.push(accent("│") + " " + truncateToWidth(value, inner, "…", true) + " " + accent("│"));
		if (inset) add();
		const { scrollTop, viewportHeight } = this.body;
		for (const value of body.slice(scrollTop, scrollTop + viewport)) add(value);
		for (const control of controls) add(control);
		if (inset) add();
		if (this.scrollable) buttons.add(muted(`PgUp/Dn  ${scrollTop + viewportHeight}/${body.length}`));
		this.buttons = buttons;
		lines.push(accent("╰─ ") + buttons.text + accent(" " + "─".repeat(width - buttons.width - 5) + "╯"));
		return lines.map(panel);
	}
}

function bodyEvents(frame: PopupFrame, input?: Input) {
	return {
		capturesViewportInput: true, focused: false, cancel: frame.cancel,
		invalidate() { frame.invalidate(); },
		handleInput(data: string) {
			const key = parseKey(data);
			if (key === "escape" || key === "ctrl+c") return frame.cancel();
			if (frame.handleKey(key)) return;
			if (key === "up") frame.body.scrollBy(-1);
			else if (key === "down") frame.body.scrollBy(1);
			else if (input) input.handleInput(data);
			else if (key === "enter") frame.cancel();
		},
		handleMouse(event: TuiMouseEvent) {
			if (frame.handleMouse(event, this)) return { handled: true };
			if (event.type === "wheel") frame.body.scrollBy(event.wheelDelta ?? 0);
			else if (event.y > 0) return;
			return { handled: true };
		},
	};
}

export function textPopup(frame: PopupFrame) {
	return {
		...bodyEvents(frame),
		get width() { return frame.width(); },
		render(width: number) {
			if (frame.tooSmall) return [truncateToWidth("请放大终端", width, "")];
			const layout = frame.layout(width);
			layout.buttons.add(frame.ui.theme.key("Esc", "关闭"), "\x1b");
			return frame.draw(layout, []);
		},
	};
}

export function fieldPopup(frame: PopupFrame, field: FieldContent) {
	const { theme } = frame.ui;
	const input = popupInput(theme, field.placeholder, field.initial);
	input.onSubmit = value => { frame.close(); field.submit(value); };
	const events = bodyEvents(frame, input);
	let fieldRow = 0;
	return {
		...events,
		get width() { return frame.width(field.secret ? undefined : input); },
		handleMouse(event: TuiMouseEvent) {
			if (field.secret || event.y !== fieldRow || event.type === "wheel") return events.handleMouse.call(this, event);
			return input.handleMouse({ ...event, y: 0, x: event.x - 2, width: event.width - 4 });
		},
		render(width: number) {
			if (frame.tooSmall) return [truncateToWidth("请放大终端", width, "")];
			const layout = frame.layout(width);
			const { rows, body, inner, buttons } = layout;
			const controls = rows >= 10 && body.length ? [""] : [];
			input.focused = this.focused;
			const value = input.getValue();
			const masked = field.secret && value ? "› " + "•".repeat(Math.min(value.length, inner - 3)) + CURSOR_MARKER : undefined;
			controls.push(theme.field(masked ?? input.render(inner)[0] ?? ""));
			buttons.add(theme.key("Enter", "确认"), "\r");
			buttons.add(theme.key("Esc", "关闭"), "\x1b");
			const lines = frame.draw(layout, controls);
			fieldRow = lines.length - 2 - Number(layout.inset);
			return lines;
		},
	};
}
