import { getMarkdownTheme, initTheme } from "../../../../src/tui/theme/theme.ts";
import { resetCapabilitiesCache, setCapabilities, stripTerminalSequences } from "@earendil-works/pi-tui";
import { afterEach, expect, it, vi } from "vitest";
import { MathMarkdown as Markdown, installMathMarkdownRenderer, warmDisplayMathRenderer } from "../../../../src/tui/chat/math/markdown.ts";

vi.mock("../../../../src/tui/chat/math/renderer.ts", () => { throw new Error("renderer unavailable"); });
afterEach(resetCapabilitiesCache);

it("图片后端加载失败后仍能在聊天中阅读公式", async () => {
	initTheme("dark", false);
	setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
	installMathMarkdownRenderer({ enabled: true, max_width_cells: 72, max_height_cells: 18, svg_scale: 2, foreground: "#d4d4d4" });
	await expect(warmDisplayMathRenderer()).rejects.toThrow();
	const reply = new Markdown("$$\nx_i^2\n$$", 0, 0, getMarkdownTheme());
	expect(reply.render(80).map(stripTerminalSequences).join("")).toContain("xᵢ²");
});
