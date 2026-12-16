import { alpha, composite, contrast, hex, hueVariant, mix, type Color } from "./color.ts";
import { GUI_BACKGROUNDS } from "../../../shared/theme.ts";

export const DEFAULT_THEME_COLOR = "#007AFF";
const black = hex("#000000"), white = hex("#FFFFFF");

function readable(seed: Color, backgrounds: readonly Color[], dark: boolean, minimum = 4.5): Color {
	const target = dark ? white : black;
	for (let step = 0; step <= 20; step++) {
		const color = mix(seed, target, step / 20);
		if (backgrounds.every((background) => contrast(color, background) >= minimum)) return color;
	}
	return target;
}

function onColor(background: Color): Color {
	return contrast(black, background) >= contrast(white, background) ? black : white;
}

// 白色主题、黑色主题也需要交互反馈，并保持实心按钮文字的对比度。
function interaction(color: Color, foreground: Color, target: Color, amount: number): Color {
	const toward = contrast(color, target) < 1.01 ? (target === white ? black : white) : target;
	for (let step = 10; step > 0; step--) {
		const candidate = mix(color, toward, amount * step / 10);
		if (contrast(candidate, foreground) >= 4.5) return candidate;
	}
	return color;
}

/** 从 OneChat 的 AppPalette 移植。浏览器画布和遮挡文字的列表底色使用不透明颜色。 */
export function generatePalette(mode: "light" | "dark", themeColor: string) {
	const dark = mode === "dark", seed = hex(themeColor);
	const tint = dark ? 0.025 : 0.012;
	const background = mix(hex(GUI_BACKGROUNDS[mode]), seed, tint * 0.5);
	const panel = mix(hex(dark ? "#2C2C2E" : "#FFFFFF"), seed, tint);
	const sidebar = mix(hex(dark ? "#242426DC" : "#EBEBF0DC"), seed, tint);
	const toolbar = mix(hex(dark ? "#1D1D1FDC" : "#F7F7F8DC"), seed, tint * 0.7);
	const foreground = hex(dark ? "#F5F5F7" : "#1D1D1F");
	const secondary = composite(hex(dark ? "#FFFFFF10" : "#3C3C4324"), background);
	const hover = composite(hex(dark ? "#FFFFFF20" : "#3C3C4330"), dark ? panel : background);
	const active = composite(hex(dark ? "#FFFFFF30" : "#3C3C4340"), dark ? panel : background);
	// 选中态: 中性为主的底色混入少量主题色染色, 与中性灰的 hover 靠色相区分, 不靠亮度硬拼.
	const selected = mix(dark ? panel : composite(sidebar, background), seed, dark ? 0.16 : 0.18);
	const surfaces = [background, panel, composite(sidebar, background), hover, secondary, selected, ...(dark ? [active] : [])];
	const primary = readable(seed, [background], dark);
	const primaryForeground = onColor(primary);
	const control = dark ? hex("#444446") : panel;
	const chart = (color: Color) => readable(color, [panel, alpha(sidebar, 1), control], dark, 3);
	const [r, g, b] = seed;
	const chartSeed = Math.max(r, g, b) - Math.min(r, g, b) < 0.05 ? hex(DEFAULT_THEME_COLOR) : seed;
	// 选中态上的主题色文字/图标需对 selected 底单独校正, 直接用 primary 对比度不足.
	const selectedForeground = readable(seed, [selected], dark);
	const userBackground = mix(panel, primary, dark ? 0.22 : 0.16);
	const userLink = readable(seed, [userBackground], dark);
	const muted = readable(hex(dark ? "#A1A1AA" : "#48484A"), surfaces, dark);
	const danger = readable(hex(dark ? "#FF453A" : "#D70015"), surfaces, dark);
	const success = readable(hex(dark ? "#30D158" : "#248A3D"), surfaces, dark);
	const warning = readable(hex(dark ? "#FFCC00" : "#936B22"), surfaces, dark);
	const dangerForeground = onColor(danger);
	const warningForeground = onColor(warning);
	const surfaceShine = hex(dark ? "#FFFFFF08" : "#FFFFFF80");
	const scrollbarBackgrounds = [...surfaces, userBackground];
	const scrollbar = (minimum: number) => readable(mix(background, primary, 0.04), scrollbarBackgrounds, dark, minimum);

	return {
		background, foreground,
		primary, "primary-foreground": primaryForeground,
		"primary-hover": interaction(primary, primaryForeground, white, 0.07),
		"primary-active": interaction(primary, primaryForeground, black, 0.1),
		secondary, "secondary-active": active,
		accent: hover, selected, "selected-foreground": selectedForeground,
		surface: panel, "panel-base": panel,
		"canvas-base": dark ? background : mix(background, alpha(sidebar, 1), 0.4),
		"glass-base": alpha(sidebar, 1), "toolbar-base": alpha(toolbar, 1),
		"control-base": control,
		"chart-1": chart(primary),
		"chart-2": chart(hueVariant(chartSeed, -65, dark ? 0.81 : 0.62, 0.13)),
		"chart-3": chart(hueVariant(chartSeed, 48, dark ? 0.74 : 0.54, 0.16)),
		"chart-4": chart(hueVariant(chartSeed, 0, dark ? 0.74 : 0.64, 0.035)),
		"soft-base": dark ? panel : hex("#F2F2F4"),
		"muted-foreground": muted,
		border: hex(dark ? "#FFFFFF16" : "#3C3C4330"), ring: primary,
		link: primary, emphasis: mix(foreground, primary, dark ? 0.3 : 0.22),
		selection: alpha(primary, dark ? 0.32 : 0.22),
		destructive: danger, "destructive-foreground": dangerForeground,
		"destructive-hover": interaction(danger, dangerForeground, white, 0.07),
		"destructive-active": interaction(danger, dangerForeground, black, 0.1),
		"danger-soft": alpha(danger, dark ? 0.14 : 0.095), success, warning,
		"warning-foreground": warningForeground,
		"warning-hover": interaction(warning, warningForeground, white, 0.07),
		"warning-active": interaction(warning, warningForeground, black, 0.1),
		"git-added": success, "git-deleted": danger, "git-modified": warning,
		"floating-shadow": hex(dark ? "#0000005C" : "#1D1D1F24"),
		"surface-shine": surfaceShine,
		"soft-shine": dark ? surfaceShine : hex("#FFFFFF20"),
		"surface-edge": hex(dark ? "#FFFFFF18" : "#1D1D1F1C"),
		"control-thumb": white,
		"meter-track": alpha(dark ? white : black, 0.1),
		"scrollbar-thumb": scrollbar(3), "scrollbar-thumb-hover": scrollbar(4.5), "scrollbar-thumb-active": scrollbar(6),
		"user-background": userBackground, "user-foreground": foreground,
		"user-muted-foreground": readable(mix(muted, primary, dark ? 0.08 : 0.06), [userBackground], dark),
		"user-link": userLink, "user-emphasis": mix(foreground, userLink, dark ? 0.35 : 0.24),
		"user-border": alpha(primary, dark ? 0.18 : 0.14),
		"user-surface": composite(alpha(white, dark ? 0.08 : 0.44), userBackground),
		"user-selection": alpha(primary, dark ? 0.22 : 0.18),
		"syntax-keyword": hex(dark ? "#CE9AC5" : "#925080"),
		"syntax-string": hex(dark ? "#A1C39B" : "#39784D"),
		"syntax-function": hex(dark ? "#98BBD9" : "#396B9A"),
		"syntax-number": hex(dark ? "#D6B087" : "#9A603A"),
	};
}
