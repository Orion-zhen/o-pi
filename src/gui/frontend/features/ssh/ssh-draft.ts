type RawLine = { kind: "raw"; text: string; ending: string };
export type SshDirective = { kind: "directive"; id: number; key: string; value: string; source: RawLine };
type Line = RawLine | SshDirective;
export type SshHost = { kind: "host"; id: number; keyword: string; pattern: string; header: RawLine; lines: Line[] };
type Section = RawLine | SshHost;
export type SshDraft = { sections: Section[]; ending: string; nextId: number };

const trivia = (line: Line | undefined): line is RawLine => line?.kind === "raw" && /^[\t ]*(?:#|$)/.test(line.text);
const takesCommand = (key: string) => /^(?:localcommand|remotecommand|proxycommand|knownhostscommand)$/i.test(key);

function valueEnd(value: string) {
	let quote = "";
	let inToken = false;
	let end = 0;
	for (let i = 0; i < value.length; i++) {
		const char = value[i];
		if (char === "#" && !inToken) break;
		const next = value[i + 1];
		if (char === "\\" && next !== undefined && ("\\\"'".includes(next) || (!quote && next === " "))) {
			inToken = true;
			end = ++i + 1;
			continue;
		}
		if (quote) { if (char === quote) quote = ""; }
		else if (char === "'" || char === '"') quote = char;
		inToken = !!quote || (char !== " " && char !== "\t");
		if (inToken) end = i + 1;
	}
	return end;
}

function directive(text: string) {
	const [, indent = "", key, separator = "", rest = ""] = /^([\t ]*)([^#=\s]+)([\t ]*(?:=[\t ]*)?)(.*)$/s.exec(text) ?? [];
	if (!key) return;
	const value = takesCommand(key) ? rest.trimEnd() : rest.slice(0, valueEnd(rest));
	return { key, value, indent, separator, tail: rest.slice(value.length) };
}

export function readSshDraft(content: string): SshDraft {
	const sections: Section[] = [];
	const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
	let host: SshHost | undefined;
	for (const [id, raw] of lines.entries()) {
		const ending = raw.endsWith("\r\n") ? "\r\n" : raw.endsWith("\n") ? "\n" : "";
		const text = raw.slice(0, raw.length - ending.length);
		const line: RawLine = { kind: "raw", text, ending };
		const field = directive(text);
		if (field) {
			const key = field.key.toLowerCase();
			if (key === "host" || key === "match") {
				if (host) finishHost(host, sections);
				if (key === "host") {
					host = { kind: "host", id, keyword: field.key, pattern: field.value, header: line, lines: [] };
					continue;
				}
				host = undefined;
			}
		}
		if (host) {
			host.lines.push(field ? { kind: "directive", id, key: field.key, value: field.value, source: line } : line);
		} else {
			sections.push(line);
		}
	}
	if (host) finishHost(host, sections);
	return { sections, ending: content.match(/\r?\n/)?.[0] ?? "\n", nextId: lines.length };
}

function finishHost(host: SshHost, sections: Section[]) {
	const trailing: RawLine[] = [];
	for (let line = host.lines.at(-1); trivia(line); line = host.lines.at(-1)) {
		trailing.push(line);
		host.lines.pop();
	}
	sections.push(host, ...trailing.reverse());
}

function writeDirective(source: RawLine, key: string, value: string, ending: string) {
	const previous = directive(source.text);
	if (!previous) return `${source.text}${key} ${value}`;
	if (key === previous.key && value === previous.value) return source.text;
	const text = previous.indent + key + (previous.separator || " ") + value;
	const comment = previous.tail.trimStart();
	// 命令类指令把行尾的 # 也作为参数。改名时将原注释移到独立行。
	if (comment.startsWith("#")) {
		if (takesCommand(key)) return previous.indent + comment + (source.ending || ending) + text;
		if (comment === previous.tail && value) return text + " " + comment;
	}
	return text + previous.tail;
}

export function writeSshDraft({ sections, ending }: SshDraft): string {
	const lines = sections.flatMap((section) => {
		if (section.kind === "raw") return [section];
		const header = { ...section.header, text: writeDirective(section.header, section.keyword, section.pattern, ending) };
		return [header, ...section.lines.map((line) => line.kind === "raw" ? line : {
			...line.source, text: writeDirective(line.source, line.key, line.value, ending),
		})];
	});
	return lines.map((line, index) => line.text + (line.ending || (index < lines.length - 1 ? ending : ""))).join("");
}

export function addSshHost(draft: SshDraft): SshDraft {
	const header: RawLine = { kind: "raw", text: "Host ", ending: draft.ending };
	return { ...draft, nextId: draft.nextId + 1, sections: [...draft.sections, { kind: "host", id: draft.nextId, keyword: "Host", pattern: "", header, lines: [] }] };
}

export function updateSshHost(draft: SshDraft, id: number, change: (host: SshHost) => SshHost): SshDraft {
	return { ...draft, sections: draft.sections.map((section) => section.kind === "host" && section.id === id ? change(section) : section) };
}

export function addSshField(draft: SshDraft, id: number, key: string): SshDraft {
	return updateSshHost({ ...draft, nextId: draft.nextId + 1 }, id, (host) => {
		const last = host.lines.findLast((line) => line.kind === "directive");
		const indent = last ? last.source.text.replace(/[^\t ].*$/s, "") : "    ";
		const source: RawLine = { kind: "raw", text: indent, ending: draft.ending };
		return { ...host, lines: [...host.lines, { kind: "directive", id: draft.nextId, key, value: "", source }] };
	});
}

export function removeSshHost(draft: SshDraft, id: number): SshDraft {
	return { ...draft, sections: draft.sections.flatMap((section): Section[] => section.kind === "host" && section.id === id
		? section.lines.filter(trivia) : [section]) };
}

export function sshHostMove(draft: SshDraft, host: SshHost, index: number, direction: -1 | 1): (() => SshDraft) | undefined {
	for (let target = index + direction; ; target += direction) {
		const neighbor = draft.sections[target];
		if (neighbor?.kind === "host") return () => {
			const sections = [...draft.sections];
			sections[index] = neighbor;
			sections[target] = host;
			return { ...draft, sections };
		};
		if (!trivia(neighbor)) return;
	}
}
