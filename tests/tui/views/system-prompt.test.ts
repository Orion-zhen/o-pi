import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";
import { SystemPromptViewer } from "../../../src/tui/views/system-prompt/viewer.ts";
import { plainTheme } from "../../../src/gui/host/session/theme.ts";

it("/system 保留行号、缩进和组合字素，滚动后按新宽度排版", () => {
	const done = vi.fn();
	const viewer = new SystemPromptViewer("  缩进\r\na👩‍💻b\r\n\r末行", plainTheme, () => 10, done, {});
	const render = (width: number) => viewer.render(width).map(stripTerminalSequences);
	expect(render(90).join("\n")).toContain("4 lines");
	const top = render(12);
	expect(top.every(line => visibleWidth(line) <= 12)).toBe(true);
	expect(top).toContain("│ 1 |   缩 │");
	expect(top).toContain("│   | 进   │");
	viewer.handleInput("\x1b[6~");
	expect(render(12)).toContain("│ 2 | a👩‍💻b │");
	viewer.handleInput("\x1b[F");
	expect(render(80).join("\n")).toContain("4 | 末行");
	viewer.handleInput("q");
	expect(done).toHaveBeenCalledOnce();
});
