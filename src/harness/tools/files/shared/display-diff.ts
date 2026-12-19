import { diffLines } from "diff";

export function countLineFeeds(text: string): number {
	let count = 0;
	for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) count++;
	return count;
}

export function generateDiffString(before: string, after: string) {
	const contextLines = 4;
	const original = before.replace(/\r\n?/gu, "\n");
	const updated = after.replace(/\r\n?/gu, "\n");
	const width = String(1 + Math.max(countLineFeeds(original), countLineFeeds(updated))).length;
	const parts = diffLines(original, updated);
	const output: string[] = [];
	const emit = (prefix: string, number: number, line: string) => output.push(`${prefix}${String(number).padStart(width)} ${line}`);
	let oldLine = 1, newLine = 1;
	let firstChangedLine: number | undefined;
	for (const [i, part] of parts.entries()) {
		const lines = part.value.split("\n");
		if (lines.at(-1) === "") lines.pop();
		if (part.added || part.removed) {
			firstChangedLine ??= newLine;
			for (const line of lines) {
				if (part.added) emit("+", newLine++, line);
				else emit("-", oldLine++, line);
			}
			continue;
		}
		// 相邻变更各保留一段上下文。两段重叠时只输出一次。
		const head = i > 0 ? Math.min(contextLines, lines.length) : 0;
		const tail = i + 1 < parts.length ? Math.max(head, lines.length - contextLines) : lines.length;
		lines.slice(0, head).forEach((line, index) => emit(" ", oldLine + index, line));
		if (head < tail && parts.length > 1) output.push(` ${" ".repeat(width)} ...`);
		lines.slice(tail).forEach((line, index) => emit(" ", oldLine + tail + index, line));
		oldLine += lines.length;
		newLine += lines.length;
	}
	return { diff: output.join("\n"), ...(firstChangedLine !== undefined && { firstChangedLine }) };
}
