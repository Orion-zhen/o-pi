import type { RootContent } from "hast";
import { refractor } from "refractor";
import tsx from "refractor/tsx";
import type { Theme } from "../ui/theme.ts";

refractor.register(tsx);

export function highlightCode(theme: Theme, code: string, lang?: string): string[] {
	const language = lang?.trim().toLowerCase().split(/\s+/, 1)[0];
	if (!language || !refractor.registered(language)) return code.split("\n");

	const { accent, danger, good, muted, teal, violet, warning } = theme;
	const tones: Record<string, (text: string) => string> = {
		comment: muted, keyword: violet, tag: violet, boolean: violet,
		function: accent, "class-name": accent, property: accent, "attr-name": accent,
		string: teal, "attr-value": teal, number: warning,
		inserted: good, deleted: danger,
	};

	function render(nodes: RootContent[], tone?: (text: string) => string): string {
		return nodes.map(node => {
			// 多行注释和字符串逐行着色，避免样式跨过代码块缩进。
			if (node.type === "text") return tone ? node.value.replace(/[^\n]+/g, tone) : node.value;
			if (node.type !== "element") return "";
			const token = node.properties.className?.find(name => Object.hasOwn(tones, name));
			return render(node.children, token ? tones[token] : tone);
		}).join("");
	}

	return render(refractor.highlight(code, language).children).split("\n");
}
