import {
	colorToOkhsl, colorToRgb, getCapabilities, parseColor, rgbColor, setCapabilities,
} from "@earendil-works/pi-tui";
import { afterEach, expect, it } from "vitest";
import { Theme } from "../../src/tui/ui/theme.ts";

const original = getCapabilities();
afterEach(() => setCapabilities(original));
const rgb = (hex: string) => colorToRgb(parseColor("#" + hex));
const mocha = "45475a f38ba8 a6e3a1 f9e2af 89b4fa f5c2e7 94e2d5 bac2de 585b70 f38ba8 a6e3a1 f9e2af 89b4fa f5c2e7 94e2d5 a6adc8".split(" ").map(rgb);

function background(text: string) {
	const index = text.match(/\x1b\[48;5;(\d+)m/);
	if (index) return colorToRgb(parseColor(Number(index[1])));
	const channels = text.match(/\x1b\[48;2;(\d+);(\d+);(\d+)m/);
	if (!channels) throw new Error("缺少背景色");
	return { r: Number(channels[1]), g: Number(channels[2]), b: Number(channels[3]) };
}

it.each([true, false])("工具和消息底色随终端色表切换，真彩色 %s", trueColor => {
	setCapabilities({ ...original, trueColor });
	const theme = new Theme();
	const colors = { background: rgb("1e1e2e"), foreground: rgb("cdd6f4") };
	theme.update({ ...colors, palette: mocha });
	const success = background(theme.success("成功"));
	const failure = background(theme.failure("失败"));
	const prompt = background(theme.prompt("问题"));
	expect(success.g - Math.max(success.r, success.b)).toBeGreaterThanOrEqual(10);
	expect(failure.r - Math.max(failure.g, failure.b)).toBeGreaterThanOrEqual(20);
	expect(prompt.b - Math.max(prompt.r, prompt.g)).toBeGreaterThanOrEqual(20);
	expect([success, failure, prompt]).not.toContainEqual(background(theme.field("执行中")));

	const palette = mocha.slice();
	palette[1] = rgb("a6e3a1");
	palette[2] = rgb("89b4fa");
	palette[4] = rgb("f38ba8");
	theme.update({ ...colors, palette });
	expect(background(theme.success("成功"))).toEqual(prompt);
	expect(background(theme.failure("失败"))).toEqual(success);
	expect(background(theme.prompt("问题"))).toEqual(failure);
});

it.each(["1e1e2e", "eff1f5"])("终端背景 #%s 下卡片明度一致，缺少色表时仍可分辨状态", hex => {
	setCapabilities({ ...original, trueColor: true });
	const theme = new Theme();
	function hsl({ r, g, b }: ReturnType<typeof background>) {
		return colorToOkhsl(rgbColor(r, g, b));
	}
	const bg = rgb(hex);
	for (const colors of [{ background: bg, palette: mocha }, { background: bg }]) {
		theme.update(colors);
		const field = hsl(background(theme.field("执行中")));
		for (const [style, slot] of [[theme.success, 2], [theme.failure, 1], [theme.prompt, 4]] as const) {
			const source = hsl(colors.palette?.[slot] ?? colorToRgb(parseColor(slot)));
			const card = hsl(background(style("内容")));
			const delta = Math.abs(card.h - source.h);
			expect(Math.min(delta, 360 - delta)).toBeLessThan(5);
			expect(card.s).toBeGreaterThan(0.1);
			expect(card.s).toBeLessThanOrEqual(source.s + 0.02);
			expect(Math.abs(card.l - field.l)).toBeLessThan(0.01);
		}
	}
});
