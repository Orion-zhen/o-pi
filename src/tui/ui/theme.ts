import {
	sliceByColumn, stripTerminalSequences, styleTextWithAnsi, truncateToWidth, visibleWidth, type SelectListTheme, type TerminalColors,
} from "@earendil-works/pi-tui";
import { diffWordsWithSpace } from "diff";
import { palette } from "./palette.ts";

// Nerd Fonts 图标，后面的空格为非 Mono 字体留出空间。
export const closeIcon = "\uea76";
export const branchIcon = "\ue0a0";
export const contextIcon = "\uebe4";
export const toolIcons = { normal: "\uf0ad", codemode: "\ueac4", mcp: "\ueae6" };

export const bold = (text: string) => styleTextWithAnsi(text, undefined, undefined, { bold: true });

// 裁切与内嵌选中项都会重置背景，恢复外层颜色让整行底色连续。
function surface(text: string, bg: string | undefined) {
	if (!bg) return text;
	return styleTextWithAnsi(text.replace(/\x1b\[(?:0|49)?m/g, "$&" + bg), undefined, bg, {});
}

// 参照 Pi 的 diff 视图，只给独立的一删一增配对。工具结果有行号，审批预览只有正负号。
function highlightReplacements(rows: string[]) {
	for (const [i, row] of rows.entries()) {
		const next = rows[i + 1];
		if (!row.startsWith("-") || !next?.startsWith("+") || rows[i - 1]?.startsWith("-") || rows[i + 2]?.startsWith("+")) continue;
		let before = row.match(/^-(?: *\d+)? /)?.[0];
		let after = next.match(/^\+(?: *\d+)? /)?.[0];
		if (!before || !after) continue;
		// 变动过大的行保留整行着色，避免压缩代码的词级比较阻塞渲染。
		const words = diffWordsWithSpace(row.slice(before.length), next.slice(after.length), { maxEditLength: 128 });
		if (!words) continue;
		for (const { value, added, removed } of words) {
			const word = added || removed ? styleTextWithAnsi(value, undefined, undefined, { inverse: true }) : value;
			if (!added) before += word;
			if (!removed) after += word;
		}
		rows[i] = before;
		rows[i + 1] = after;
	}
}

export class Theme {
	private colors = palette();

	update(colors: TerminalColors) {
		this.colors = palette(colors);
	}

	get editor() { return this.colors.editor; }

	readonly accent = (text: string) => styleTextWithAnsi(text, this.colors.accent, undefined, {});
	readonly teal = (text: string) => styleTextWithAnsi(text, this.colors.teal, undefined, {});
	readonly violet = (text: string) => styleTextWithAnsi(text, this.colors.violet, undefined, {});
	readonly good = (text: string) => styleTextWithAnsi(text, this.colors.good, undefined, {});
	readonly warning = (text: string) => styleTextWithAnsi(text, this.colors.warning, undefined, {});
	readonly danger = (text: string) => styleTextWithAnsi(text, this.colors.danger, undefined, {});
	readonly muted = (text: string) => styleTextWithAnsi(text, this.colors.muted, undefined, { dim: !this.colors.muted });
	readonly rule = (text: string) => styleTextWithAnsi(text, this.colors.rule, undefined, { dim: !this.colors.muted });
	readonly panel = (text: string) => surface(text, this.colors.panel);
	readonly field = (text: string) => surface(text, this.colors.field);
	readonly custom = (text: string) => surface(text, this.colors.custom);
	readonly prompt = (text: string) => this.colors.prompt
		? surface(text, this.colors.prompt) : text.replace(/^ /, this.accent("▎"));
	readonly success = (text: string) => surface(text, this.colors.success);
	readonly failure = (text: string) => surface(text, this.colors.failure);
	readonly backdrop = (text: string) => styleTextWithAnsi(stripTerminalSequences(text), this.colors.backdrop, undefined, { dim: !this.colors.backdrop });
	readonly selected = (text: string) => surface(this.accent(bold(text)), this.colors.selection);
	readonly key = (key: string, label: string) => bold(key) + this.muted(" " + label);
	readonly diff = (text: string) => {
		const rows = text.split("\n");
		highlightReplacements(rows);
		return rows.map(row => row.startsWith("+") ? this.good(row) : row.startsWith("-") ? this.danger(row) : this.muted(row)).join("\n");
	};

	listTheme(width: () => number): SelectListTheme {
		return {
			selectedPrefix: this.accent,
			selectedText: text => this.selected(truncateToWidth(text, width(), "", true)),
			description: this.muted, scrollInfo: this.muted, noMatch: () => this.muted("  无匹配项"),
		};
	}
}

export function fileLabel(label: string, width: number) {
	const size = visibleWidth(label);
	if (size <= width) return label;
	const head = Math.min(12, Math.floor(width / 3));
	const tail = Math.max(0, width - head - 1);
	return sliceByColumn(label, 0, head, true) + "…" + sliceByColumn(label, size - tail, tail, true);
}

export function plain(text: string) {
	return stripTerminalSequences(text).replace(/\r\n?/g, "\n").replace(/\t/g, "    ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
}

export const line = (text: string) => plain(text).replace(/\n+/g, " ");
