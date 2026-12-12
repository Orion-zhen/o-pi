import { fuzzyFilter, type AutocompleteItem, type AutocompleteProvider, type AutocompleteSuggestions } from "@earendil-works/pi-tui";
import type { Workbench } from "../workbench/workbench.ts";
import { fileReference, trailingFileReference } from "../../gui/shared/file-reference.ts";
import type { GuiSnapshot } from "../../gui/shared/protocol/state.ts";
import { commands } from "../commands/catalog.ts";
import { modelSuggestions } from "../commands/models.ts";

export class Completion implements AutocompleteProvider {
	private suggested?: { text: string; row: number; column: number };

	constructor(private ui: Workbench) {}

	matches(text: string, row: number, column: number) {
		return this.suggested?.text === text && this.suggested.row === row && this.suggested.column === column;
	}

	private async command(text: string, snapshot: GuiSnapshot | null) {
		const space = text.indexOf(" ");
		if (space < 0) {
			const query = text.slice(1);
			if (query.includes("/")) return null;
			const items = fuzzyFilter(commands(snapshot?.commands ?? []), query, item => item.value.slice(1));
			return { prefix: text, items };
		}
		if (!snapshot || text.startsWith("/panel ")) return null;
		const prefix = text.slice(space + 1);
		let items: AutocompleteItem[];
		if (text.startsWith("/model ")) items = modelSuggestions(snapshot, prefix);
		else if (text.startsWith("/export ")) items = [{ value: "jsonl", label: "jsonl" }].filter(item => item.value.startsWith(prefix));
		else items = await this.ui.client.query({ query: "complete", text }, snapshot.sessionId);
		return items.some(item => item.value === prefix) ? null : { prefix, items };
	}

	async getSuggestions(lines: string[], row: number, column: number, { signal, force }: { signal: AbortSignal; force?: boolean }) {
		const snapshot = this.ui.snapshot;
		const text = lines.join("\n");
		const reference = trailingFileReference.exec(lines[row]?.slice(0, column) ?? "")?.[0];
		let suggestions: AutocompleteSuggestions | null;
		try {
			if (reference && snapshot) {
				const path = reference.replace(/^@["']?/, "");
				const files = await this.ui.client.query({ query: "files", prefix: path }, snapshot.sessionId);
				const start = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
				const items = files.map(file => ({ label: file.slice(start), value: fileReference(file, file.endsWith("/")) }));
				suggestions = { prefix: reference, items };
			} else if (lines.length === 1 && text.startsWith("/") && column === text.length) {
				suggestions = await this.command(text, snapshot);
			} else return null;
		} catch (error) {
			// 输入中的目录可能暂时不存在，只在主动请求补全时提示。
			if ((!reference || force) && !signal.aborted && this.ui.snapshot?.sessionId === snapshot?.sessionId) this.ui.error(error);
			return null;
		}
		if (!suggestions?.items.length || signal.aborted || this.ui.snapshot?.sessionId !== snapshot?.sessionId) return null;
		this.suggested = { text, row, column };
		return suggestions;
	}

	applyCompletion(lines: string[], row: number, column: number, item: AutocompleteItem, prefix: string) {
		const original = lines[row];
		if (!original || !this.matches(lines.join("\n"), row, column)) {
			return { lines, cursorLine: row, cursorCol: column };
		}
		const start = column - prefix.length;
		const value = start === 0 && prefix.startsWith("/") ? item.value + " " : item.value;
		let suffix = original.slice(column);
		if (/^@["']/.test(prefix) && prefix[1] === suffix[0]) suffix = suffix.slice(1);
		if (value.endsWith(" ") && suffix.startsWith(" ")) suffix = suffix.slice(1);
		const next = [...lines];
		next[row] = original.slice(0, start) + value + suffix;
		return { lines: next, cursorLine: row, cursorCol: start + value.length };
	}
}
