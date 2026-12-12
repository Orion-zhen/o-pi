import {
	backgroundAnsi, colorToOklch, colorToRgb, foregroundAnsi, getTerminalColorMode, mixColors, parseColor, rgbColor, stripTerminalSequences,
	styleTextWithAnsi, truncateToWidth, type Color, type RgbColor, type SelectListTheme,
} from "@earendil-works/pi-tui";
import { diffWordsWithSpace } from "diff";

// Nerd Fonts 图标，后面的空格为非 Mono 字体留出空间。
export const closeIcon = "\uea76";
export const branchIcon = "\ue0a0";
export const contextIcon = "\uebe4";
export const toolIcons = { normal: "\uf0ad", codemode: "\ueac4", mcp: "\ueae6" };

export const bold = (text: string) => styleTextWithAnsi(text, undefined, undefined, { bold: true });

function palette(background?: RgbColor) {
	const mode = getTerminalColorMode();
	const bg = background && rgbColor(background.r, background.g, background.b);
	const light = bg && colorToOklch(bg).l > 0.6;
	const ink = parseColor(light ? "#172037" : "#eef3ff");
	function mix(amount: number, color = ink) {
		if (!bg) return;
		const value = mixColors(bg, color, amount, "srgb");
		if (mode === "truecolor") return value;
		// 256 色的色立方在近黑和近白处跨度很大，薄底色和灰字用连续灰阶。
		const { r, g, b } = colorToRgb(value);
		const gray = Math.round((r + 2 * g + b) / 4);
		return rgbColor(gray, gray, gray);
	}
	const color = (dark: string, bright: string, ansi: number) => parseColor(bg ? light ? bright : dark : ansi);
	const fg = (value?: Color) => value && foregroundAnsi(value, mode);
	const fill = (value?: Color) => value && backgroundAnsi(value, mode);
	const border = (dark: string, bright: string, ansi: number) => {
		const code = fg(color(dark, bright, ansi));
		return (text: string) => styleTextWithAnsi(text, code, undefined, {});
	};
	const blue = color("#89bbff", "#115db7", 12);
	const violet = color("#c1a8ff", "#7346b1", 5);
	const green = color("#7cd6a4", "#17764b", 2);
	const red = color("#ff8c94", "#bc3044", 1);
	return {
		// Pi 编辑器用边线表示思考档位，命令模式单独使用绿色。
		editor: {
			off: border("okhsl(229 8% 49%)", "okhsl(223 5% 80%)", 8),
			minimal: border("okhsl(232 20% 52%)", "okhsl(229 14% 78%)", 8),
			low: border("okhsl(232 45% 54%)", "okhsl(232 33% 76%)", 6),
			medium: border("okhsl(263 59% 56%)", "okhsl(264 48% 74%)", 12),
			high: border("okhsl(295 73% 59%)", "okhsl(295 62% 72%)", 5),
			xhigh: border("okhsl(337 81% 61%)", "okhsl(337 74% 70%)", 13),
			max: border("okhsl(20 99% 63%)", "okhsl(20 98% 68%)", 3),
			shell: border("okhsl(159 64% 65%)", "okhsl(159 74% 55%)", 2),
		},
		accent: fg(blue), teal: fg(color("#76d6cc", "#006e72", 6)), violet: fg(violet),
		good: fg(green), warning: fg(color("#f2c17c", "#935709", 3)),
		danger: fg(red),
		muted: fg(mix(light ? 0.67 : 0.64)), rule: fg(mix(0.22) ?? parseColor(8)),
		panel: fill(mix(0.045)), field: fill(mix(0.085)), custom: fill(mix(0.085, violet)),
		selection: fill(mix(light ? 0.13 : 0.19, blue)),
		prompt: fill(mix(0.115, blue)), success: fill(mix(0.095, green)), failure: fill(mix(0.12, red)),
		backdrop: fg(mix(0.35)),
	};
}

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

	update(background: RgbColor) {
		this.colors = palette(background);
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

export function plain(text: string) {
	return stripTerminalSequences(text).replace(/\r\n?/g, "\n").replace(/\t/g, "    ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
}

export const line = (text: string) => plain(text).replace(/\n+/g, " ");
