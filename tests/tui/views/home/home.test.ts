import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { formatStartupBanner } from "../../../../src/tui/views/home/banner.ts";
import { formatHomeFooter, formatHomePage, selectHomeTip } from "../../../../src/tui/views/home/home.ts";
import { defaultTuiConfig, homeSnapshot, plainTheme, tuiSnapshot } from "../../shell/fixtures.ts";

const config = defaultTuiConfig().home;
const theme = plainTheme();
const editor = ["─ NEW SESSION ─", "Ask anything...", "─ ● ready ─"];
const options = { tip: selectHomeTip("session-test"), animation: { reveal: 1, wave: 1, orbit: 0 } };

describe("startup home", () => {
	it("宽屏展示工作区、上下文、工具和技能，缩窄后仍保留输入和工作区", () => {
		const snapshot = homeSnapshot({ tokens: 0, contextWindow: 200_000, percent: 0 });
		const wide = formatHomePage(snapshot, config, 120, editor, theme, { ...options, height: 28 });
		for (const value of ["pi-dev", "0 / 200k", "11/11", "3 skills"]) expect(wide.join("\n")).toContain(value);
		const narrow = formatHomePage(snapshot, config, 40, editor, theme, { ...options, height: 14 });
		expect(narrow).toHaveLength(14);
		expect(narrow.every(line => visibleWidth(line) <= 40)).toBe(true);
		expect(narrow.map(line => line.trim())).toContain("Ask anything...");
		expect(narrow.join("\n")).toContain("pi-dev");
	});

	it("多行输入占满终端时只显示完整输入框", () => {
		const input = Array.from({ length: 24 }, (_, i) => `input ${i}`);
		const lines = formatHomePage(homeSnapshot(), config, 120, input, theme, { ...options, height: 24 });
		expect(lines.map(line => line.trim())).toEqual(input);
	});

	it("未选择模型的新会话不显示上下文面板", () => {
		const lines = formatHomePage(tuiSnapshot(), config, 120, editor, theme, { ...options, height: 28 });
		expect(lines.join("\n")).not.toContain("CONTEXT");
	});

	it("普通终端的启动横幅展示当前模型，窄屏优先显示工作区", () => {
		const snapshot = tuiSnapshot({ cwd: "/repo/这是一个很长的中文目录名称", model: { id: "auto", provider: "router", reasoning: true }, availableProviderCount: 2, thinkingLevel: "high" });
		expect(formatStartupBanner(snapshot, config, 120, theme).join("\n")).toContain("(router) auto • high");
		const narrow = formatStartupBanner(snapshot, config, 24, theme);
		expect(narrow.join("\n")).toContain("/repo/");
		expect(narrow.every(line => visibleWidth(line) <= 24)).toBe(true);
	});

	it("首页页脚缩窄后仍能看到命令提示和版本", () => {
		const [line] = formatHomeFooter(config, 40, theme);
		expect(line).toContain("/ commands");
		expect(line).toContain("O Pi v");
	});
});
