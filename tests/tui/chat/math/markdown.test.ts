import { getMarkdownTheme, initTheme } from "../../../../src/tui/theme/theme.ts";
import { resetCapabilitiesCache, setCapabilities, setCellDimensions, stripTerminalSequences } from "@earendil-works/pi-tui";
import { getKittyImageMetadata } from "@earendil-works/pi-tui/dist/terminal-image.js";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { MathMarkdown as Markdown, installMathMarkdownRenderer, warmDisplayMathRenderer } from "../../../../src/tui/chat/math/markdown.ts";

const config = { enabled: true, max_width_cells: 72, max_height_cells: 18, svg_scale: 2, foreground: "#d4d4d4" };

beforeAll(async () => {
	initTheme("dark", false);
	await warmDisplayMathRenderer();
});
afterEach(() => { resetCapabilitiesCache(); vi.restoreAllMocks(); });

function markdown(source: string, images: "kitty" | "iterm2" | null = "kitty", enabled = true) {
	setCapabilities({ images, trueColor: true, hyperlinks: false });
	setCellDimensions({ widthPx: 9, heightPx: 18 });
	installMathMarkdownRenderer({ ...config, enabled });
	return new Markdown(source, 0, 0, getMarkdownTheme());
}

it("回复流式更新时只把完整的独立公式转为图片，保留行内文本和代码示例", () => {
	const prefix = "Inline $x_i^2$.\n\n```latex\n$$example$$\n```\n\n$$\nx_i^2";
	const reply = markdown(prefix);
	expect(reply.render(80).join("")).not.toContain("\u001b_G");
	reply.setText(`${prefix}\n$$\n\nAnother formula:\n\\[y^2\\]`);
	const lines = reply.render(80);
	expect(lines.filter(line => getKittyImageMetadata(line))).toHaveLength(2);
	const text = lines.map(stripTerminalSequences).join("\n");
	for (const value of ["Inline xᵢ².", "$$example$$", "Another formula:"]) expect(text).toContain(value);
});

it("Kitty 以正文宽度显示多行公式，并保留全屏滚动所需的图片尺寸", () => {
	const warn = vi.spyOn(console, "warn");
	const source = String.raw`\begin{aligned}
\braket{\psi|\phi} &= \boldsymbol{u} \cdot \boldsymbol{v} \\
\qty(\frac{a}{b}) &< \cancel{x} + 45\degree \quad (x \in \mathbb{R})
\end{aligned}`;
	const reply = markdown(source);
	const image = reply.render(24).map(getKittyImageMetadata).find(Boolean);
	expect(image?.columns).toBeGreaterThan(0);
	expect(image?.columns).toBeLessThanOrEqual(24);
	expect(image?.rows).toBeGreaterThan(1);
	expect(image?.widthPx).toBeGreaterThan(0);
	expect(image?.heightPx).toBeGreaterThan(0);
	const wider = reply.render(100).map(getKittyImageMetadata).find(Boolean);
	expect(wider?.columns).toBeGreaterThan(24);
	expect(wider?.columns).toBeLessThanOrEqual(config.max_width_cells);
	expect(warn).not.toHaveBeenCalled();
});

it("iTerm2 使用自身的图片协议显示块级公式", () => {
	const output = markdown("$$\\frac{x^2}{y}$$", "iterm2").render(80).join("");
	expect(output).toContain("\u001b]1337;File=");
	expect(output).not.toContain("\\frac");
});

it.each([[null, true], ["kitty", false]] as const)("图片协议为 %s、增强开关为 %s 时回退到 Pi 文本公式", (images, enabled) => {
	const output = markdown("$$\nx_i^2\n$$", images, enabled).render(80).map(stripTerminalSequences).join("");
	expect(output).toContain("xᵢ²");
});

it("无法渲染的公式仍显示源码", () => {
	const source = String.raw`\begin{unknown}x\end{unknown}`;
	const output = markdown(`$$\n${source}\n$$`).render(80).join("");
	expect(output).toContain(source);
	expect(output).not.toContain("\u001b_G");
});
