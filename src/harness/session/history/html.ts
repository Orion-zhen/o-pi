import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { Tool } from "@earendil-works/pi-ai";
import { colorToHex, colorToRgb, indexedColor, parseColor } from "@earendil-works/pi-tui/dist/colors.js";
import { installationRoot } from "../../platform/installation.ts";
import type { SessionManager } from "./manager.ts";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";

type Color = string | number;
interface Theme {
	colors: Record<string, Color>;
	vars?: Record<string, Color>;
	export?: { pageBg?: Color; cardBg?: Color; infoBg?: Color };
}

function themeCss(directory: string, name: string) {
	const builtin = join(directory, "themes", name + ".json");
	const file = existsSync(builtin) ? builtin : join(getAgentDir(), "themes", name + ".json");
	const theme: Theme = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
	function resolve(value: Color, seen = new Set<string>()): string {
		if (typeof value === "number") return colorToHex(indexedColor(value));
		if (value === "") return "";
		const variable = theme.vars?.[value];
		if (variable === undefined) return colorToHex(parseColor(value));
		if (seen.has(value)) throw new Error(`主题变量循环引用 ${value}`);
		return resolve(variable, seen.add(value));
	}
	const colors = Object.fromEntries(Object.entries(theme.colors).map(([key, value]) => [key, resolve(value)]));
	const base = colors.userMessageBg || "#343541";
	const { r, g, b } = colorToRgb(parseColor(base));
	const linear = (channel: number) => {
		const s = channel / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	const light = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b) > 0.5;
	const adjust = (k: number) => `rgb(${Math.round(r * k)}, ${Math.round(g * k)}, ${Math.round(b * k)})`;
	const page = resolve(theme.export?.pageBg ?? "") || adjust(light ? 0.96 : 0.7);
	const card = resolve(theme.export?.cardBg ?? "") || (light ? base : adjust(0.85));
	const info = resolve(theme.export?.infoBg ?? "") ||
		`rgb(${Math.min(255, r + (light ? 10 : 20))}, ${Math.min(255, g + (light ? 5 : 15))}, ${Math.max(0, b - (light ? 20 : 0))})`;
	const variables = Object.entries({ ...colors, exportPageBg: page, exportCardBg: card, exportInfoBg: info })
		.map(([key, color]) => `--${key}: ${color};`).join("\n      ");
	return { variables, page, card, info };
}

/** HTML 内嵌整棵会话树和当前叶。浏览其他分支无需连接工作区或重新执行工具。 */
export function exportHtml(manager: SessionManager, state: { systemPrompt: string; tools: readonly Tool[] }, themeName: string | undefined, label?: (name: string) => string | undefined) {
	const file = manager.getSessionFile();
	if (!file || !existsSync(file)) throw new Error("Nothing to export yet - start a conversation first");
	const directory = join(installationRoot(), "assets/export-html");
	const asset = (path: string) => readFileSync(join(directory, path), "utf8");
	let theme;
	try { theme = themeCss(directory, themeName ?? "system"); }
	catch (error) {
		if (!themeName || themeName === "system") throw error;
		theme = themeCss(directory, "system");
	}
	const { variables, page, card, info } = theme;
	const entries = manager.getEntries();
	const toolLabels: Record<string, string> = {};
	for (const entry of entries) {
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		for (const block of entry.message.content) {
			if (block.type !== "toolCall" || !block.name.startsWith("mcp__")) continue;
			toolLabels[block.name] = label?.(block.name) ?? block.name.slice(5).replace("__", "/");
		}
	}
	const data = { header: manager.getHeader(), entries, leafId: manager.getLeafId(), systemPrompt: state.systemPrompt,
		tools: state.tools.map(({ name, description, parameters }) => ({ name, description, parameters })), toolLabels };
	const css = asset("template.css").replace("{{THEME_VARS}}", () => variables)
		.replace("{{BODY_BG}}", page).replace("{{CONTAINER_BG}}", card).replace("{{INFO_BG}}", info);
	return asset("template.html")
		.replace("{{CSS}}", () => css)
		.replace("{{JS}}", () => asset("template.js"))
		.replace("{{SESSION_DATA}}", () => Buffer.from(JSON.stringify(data)).toString("base64"))
		.replace("{{MARKED_JS}}", () => asset("vendor/marked.min.js"))
		.replace("{{MARKED_CJK_FRIENDLY_JS}}", () => asset("vendor/marked-cjk-friendly.min.js"))
		.replace("{{HIGHLIGHT_JS}}", () => asset("vendor/highlight.min.js"));
}
