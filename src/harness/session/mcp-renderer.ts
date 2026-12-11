import { stripVTControlCharacters } from "node:util";
import type { ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Container, getImageDimensions, imageFallback, Spacer, Text, truncateToWidth } from "@earendil-works/pi-tui";

/** HTML 导出通过终端组件排版。这里不连接服务，历史中的工具也能渲染。 */
export function createMcpToolRenderers(label: string): ToolRenderers {
	return {
		renderCall(args, theme, context) {
			const title = theme.fg("toolTitle", theme.bold(label));
			const entries = args == null ? [] : typeof args === "object" && !Array.isArray(args) ? Object.entries(args) : [["args", args] as const];
			if (!entries.length) return new Text(title, 0, 0);
			if (context.expanded) {
				const lines = entries.map(([key, value]) => {
					const text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? String(value);
					return `  ${key}: ${text.replace(/\t/g, "   ").replace(/\r/g, "").replace(/\n/g, "\n    ")}`;
				});
				return new Text(`${title}\n${theme.fg("muted", lines.join("\n"))}`, 0, 0);
			}
			const pairs = entries.map(([k, v]) => `${k}=${JSON.stringify(v) ?? String(v)}`).join(" ");
			return new Text(`${title} ${theme.fg("muted", pairs.length > 100 ? `${pairs.slice(0, 97)}...` : pairs)}`, 0, 0);
		},
		renderResult(result, options, theme, context) {
			const texts = result.content.flatMap(b => b.type === "text" ? [stripVTControlCharacters(b.text).replace(/[\x00-\x08\x0B-\x1F\uFFF9-\uFFFB]/g, "")] : []);
			const images = result.content.flatMap(b => b.type === "image" ? [imageFallback(b.mimeType, getImageDimensions(b.data, b.mimeType) ?? undefined)] : []);
			const output = [...texts, ...images].join("\n").trim();
			const component = new Container();
			if (!output) return component;
			const styled = output.replace(/\t/g, "   ").split("\n").map(line => theme.fg(context.isError ? "error" : "toolOutput", line)).join("\n");
			const text = new Text(styled, 0, 0);
			component.addChild(new Spacer(1));
			if (options.expanded) component.addChild(text);
			else {
				component.addChild({ invalidate() { text.invalidate(); }, render(width) {
					const lines = text.render(width);
					if (lines.length <= 5) return lines;
					const hint = `${theme.fg("muted", `... (${lines.length - 5} more lines,`)} ${context.keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
					return [...lines.slice(0, 5), truncateToWidth(hint, width, "...")];
				} });
				if (result.details?.fullOutputPath) component.addChild(new Text(theme.fg("muted", `Full output: ${result.details.fullOutputPath}`), 0, 0));
			}
			return component;
		},
	};
}
