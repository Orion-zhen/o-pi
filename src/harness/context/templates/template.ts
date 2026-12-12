import type { SourceInfo } from "../../workspace/resources/source.ts";

export interface PromptTemplate extends SourceInfo {
	name: string;
	description: string;
	argumentHint?: string;
	content: string;
}

export function promptTemplate(
	source: SourceInfo, fileName: string, frontmatter: Record<string, unknown>, body: string,
): PromptTemplate {
	const name = fileName.replace(/\.md$/, "");
	let description = typeof frontmatter.description === "string" ? frontmatter.description : "";
	if (!description) {
		const first = body.split("\n").find(line => line.trim()) ?? "";
		description = first.length > 60 ? first.slice(0, 60) + "..." : first;
	}
	const hint = frontmatter["argument-hint"];
	return { ...source, name, description, ...(typeof hint === "string" && hint && { argumentHint: hint }), content: body };
}

export function expandPromptTemplate(text: string, templates: ReadonlyMap<string, PromptTemplate>): string {
	const match = /^\/(\S+)(?:\s+(.*))?$/s.exec(text);
	const name = match?.[1];
	if (!name) return text;
	const template = templates.get(name);
	if (!template) return text;

	const args = parseCommandArgs(match[2] ?? "");
	const all = args.join(" ");
	const value = (key: string) => key === "@" || key === "ARGUMENTS" ? all : args[Number(key) - 1] ?? "";
	return template.content.replace(
		/\$\{(\d+|ARGUMENTS|@):-([^}]*)\}|\$\{@:(\d+)(?::(\d+))?\}|\$(ARGUMENTS|@|\d+)/g,
		(_match, target, fallback, offset, length, simple) => {
			if (simple) return value(simple);
			if (target) return value(target) || fallback;
			const start = Math.max(0, Number(offset) - 1);
			return args.slice(start, length ? start + Number(length) : undefined).join(" ");
		},
	);
}

/** 只有参数开头的引号参与分组。未闭合时保留原文，按空白分词。 */
function parseCommandArgs(text: string): string[] {
	const args: string[] = [];
	let i = 0;
	while (i < text.length) {
		if (/\s/.test(text.charAt(i))) { i++; continue; }
		let prefix = "";
		const quote = text.charAt(i);
		if (quote === '"' || quote === "'") {
			let end = text.indexOf(quote, i + 1);
			while (end >= 0 && text[end - 1] === "\\") end = text.indexOf(quote, end + 1);
			if (end >= 0) {
				prefix = text.slice(i + 1, end).replaceAll("\\" + quote, quote);
				i = end + 1;
			}
		}
		const start = i;
		while (i < text.length && !/\s/.test(text.charAt(i))) i++;
		args.push(prefix + text.slice(start, i));
	}
	return args;
}
