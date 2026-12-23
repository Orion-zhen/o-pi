import { fuzzyFilter, type AutocompleteItem, type AutocompleteProvider, type AutocompleteSuggestions } from "@earendil-works/pi-tui";
import type { Workbench } from "../workbench/workbench.ts";
import { completeFileReference, parseFileReference } from "../../client/file-reference.ts";
import { isNativeError } from "../../harness/workspace/filesystem/kernel/native-error.ts";
import type { SessionSnapshot } from "../../protocol/session-snapshot.ts";
import { commands, completeLocal } from "../commands/catalog.ts";

export class Completion implements AutocompleteProvider {
	private suggested?: { text: string; row: number; column: number };

	constructor(private ui: Workbench) {}

	matches(text: string, row: number, column: number) {
		return this.suggested?.text === text && this.suggested.row === row && this.suggested.column === column;
	}

	private async command(text: string, snapshot: SessionSnapshot | null) {
		const space = text.indexOf(" ");
		if (space < 0) {
			const query = text.slice(1);
			if (query.includes("/")) return null;
			const items = fuzzyFilter(commands(snapshot?.commands ?? []), query, item => item.value.slice(1));
			return { prefix: text, items };
		}
		if (!snapshot) return null;
		const prefix = text.slice(space + 1);
		const items = completeLocal(snapshot, text.slice(1, space), prefix)
			?? await this.ui.query({ query: "complete", text });
		return items.some(item => item.value === prefix) ? null : { prefix, items };
	}

	async getSuggestions(lines: string[], row: number, column: number, { signal, force }: { signal: AbortSignal; force?: boolean }) {
		const snapshot = this.ui.snapshot;
		const text = lines.join("\n");
		const reference = parseFileReference(lines[row]?.slice(0, column) ?? "");
		let suggestions: AutocompleteSuggestions | null;
		try {
			if (reference && snapshot) {
				const files = await this.ui.query({ query: "files", prefix: reference.prefix });
				const items = files.map(({ label, value }) => ({ label, value: completeFileReference(value) }));
				suggestions = { prefix: reference.raw, items };
			} else if (lines.length === 1 && text.startsWith("/") && column === text.length) {
				suggestions = await this.command(text, snapshot);
			} else return null;
		} catch (error) {
			if (signal.aborted) return null;
			if (reference && !force && (isNativeError(error, "not-found") || isNativeError(error, "not-directory"))) return null;
			this.ui.error(error);
			return null;
		}
		if (!suggestions?.items.length || signal.aborted) return null;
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
