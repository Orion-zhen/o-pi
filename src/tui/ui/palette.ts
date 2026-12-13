import {
	backgroundAnsi, colorToOkhsl, colorToOklch, colorToRgb, foregroundAnsi, getTerminalColorMode, indexedColor, mixColors,
	okhslColor, oklchColor, rgbColor, styleTextWithAnsi, type Color, type RgbColor, type TerminalColors,
} from "@earendil-works/pi-tui";

const rgb = ({ r, g, b }: RgbColor) => rgbColor(r, g, b);

function luminance(color: Color) {
	const { r, g, b } = colorToRgb(color);
	const linear = (v: number) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	return 0.2126 * linear(r / 255) + 0.7152 * linear(g / 255) + 0.0722 * linear(b / 255);
}

// 参照 Pi system 主题，明度越接近黑白，饱和度越低。不放大终端原色的色度。
function panelColor(source: Color, lightness: number) {
	const { h, s, l } = colorToOkhsl(source);
	const weight = (value: number) => Math.exp(-8 * (value - 0.5) ** 2);
	// 未收到色表时只借用标准 ANSI 色相，避免把标准深蓝的高饱和度带入底色。
	if (source.kind === "indexed") return okhslColor(h, s * weight(lightness), lightness);
	const falloff = Math.min(1, weight(lightness) / weight(l));
	const color = okhslColor(h, s * falloff, lightness);
	const cap = colorToOklch(source).c * falloff;
	const target = colorToOklch(color);
	return target.c > cap ? oklchColor(target.l, cap, h) : color;
}

// 256 色的浅底色容易舍入到同一档灰色。按色相选择相邻两档组成的彩色色块。
function cubeColor(color: Color) {
	const { r, g, b } = colorToRgb(color);
	if (r === g && g === b) return color;
	const mid = (Math.min(r, g, b) + Math.max(r, g, b)) / 2;
	const low = [0, 95, 135, 175, 215, 255].findLastIndex(level => level < mid);
	const channel = (value: number) => value > mid ? low + 1 : low;
	return indexedColor(16 + 36 * channel(r) + 6 * channel(g) + channel(b));
}

export function palette({ foreground, background, palette: colors }: TerminalColors = {}) {
	const mode = getTerminalColorMode();
	const bg = background && rgb(background);
	const base = bg ? luminance(bg) : 0;
	const lighter = 1.05 / (base + 0.05) > (base + 0.05) / 0.05;
	const ink = foreground ? rgb(foreground) : oklchColor(lighter ? 1 : 0, 0, 0);
	const ansi = bg && colors?.map(rgb);
	// 纯黑附近的小比例混色会舍入到黑色，抬高混色起点，不改终端背景。
	const channels = bg && colorToOklch(bg);
	const start = channels && channels.l < 0.13 ? oklchColor(0.13, channels.c, channels.h) : bg;

	// 保留终端色相，仅在文字对比度不足 4.5:1 时调整 OKLCH 明度。
	function readable(color: Color, surface: number) {
		const enough = (value: Color) => lighter ? luminance(value) + 0.05 >= (surface + 0.05) * 4.5
			: surface + 0.05 >= (luminance(value) + 0.05) * 4.5;
		if (enough(color)) return color;
		const { l, c, h } = colorToOklch(color);
		let near = l, far = lighter ? 1 : 0;
		for (let i = 0; i < 10; i++) {
			const mid = (near + far) / 2;
			if (enough(oklchColor(mid, c, h))) far = mid;
			else near = mid;
		}
		return oklchColor(far, c, h);
	}

	function neutral(amount: number) {
		if (!start) return;
		const value = mixColors(start, ink, amount, "oklch");
		if (mode === "truecolor") return value;
		// 256 色的色立方在近黑和近白处跨度很大，薄底色和灰字用连续灰阶。
		const { r, g, b } = colorToRgb(value);
		const gray = Math.round((r + 2 * g + b) / 4);
		return rgbColor(gray, gray, gray);
	}

	// 卡片共用感知明度。深色背景越接近黑色，卡片需要提亮得越多。
	const lightness = bg ? colorToOkhsl(bg).l : 0;
	const level = lighter ? Math.hypot(lightness, 0.175) : lightness - 0.05;
	function tint(index: number) {
		if (!bg) return;
		const color = panelColor(ansi?.[index] ?? indexedColor(index), level);
		return mode === "256color" && index !== 8 ? cubeColor(color) : color;
	}

	const panel = neutral(0.045), field = tint(8), custom = tint(5);
	const prompt = tint(4), success = tint(2), failure = tint(1);
	// 同一文字样式会绘制在多种底色上，按对比度最低的底色校正。
	const surfaces = [panel, field, custom, prompt, success, failure];
	const worst = lighter ? Math.max : Math.min;
	const limit = surfaces.reduce((y, color) => color ? worst(y, luminance(color)) : y, base);
	const fg = (value?: Color) => value && foregroundAnsi(value, mode);
	const fill = (value?: Color) => value && backgroundAnsi(value, mode);
	function tone(index: number) {
		const source = ansi?.[index];
		if (!source) return foregroundAnsi(indexedColor(index), mode);
		const value = readable(source, limit);
		return foregroundAnsi(mode === "256color" && value === source ? indexedColor(index) : value, mode);
	}
	const border = (code: string) => (text: string) => styleTextWithAnsi(text, code, undefined, {});
	const muted = neutral(0.65);
	const accent = tone(4), teal = tone(6), violet = tone(5), good = tone(2), warning = tone(3);
	return {
		editor: {
			off: border(fg(neutral(0.42)) ?? tone(8)), minimal: border(fg(neutral(0.55)) ?? tone(8)),
			low: border(teal), medium: border(accent), high: border(violet), xhigh: border(tone(13)),
			max: border(warning), shell: border(good),
		},
		accent, teal, violet, good, warning, danger: tone(1),
		muted: fg(muted && readable(muted, limit)), rule: fg(neutral(0.22) ?? indexedColor(8)),
		panel: fill(panel), field: fill(field), custom: fill(custom), selection: fill(prompt),
		prompt: fill(prompt), success: fill(success), failure: fill(failure), backdrop: fg(neutral(0.35)),
	};
}
