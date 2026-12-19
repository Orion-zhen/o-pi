import type { MutationSnapshot } from "../../../workspace/filesystem/contracts/mutation.ts";
import type { FsError } from "../../../workspace/filesystem/contracts/result.ts";
import { decodeText } from "../../../workspace/filesystem/services/text.ts";
import type { MutationLineRange } from "../../../workspace/lsp/types.ts";
import type { FileObservations } from "../runtime/observation-store.ts";
import { countLineFeeds } from "../shared/display-diff.ts";
import { fail, isFailed, mapFsError } from "../shared/result.ts";
import { validateReplacements } from "./validation.ts";
import type { EditReplacement } from "./types.ts";

function staleRead(path: string, expected: unknown, actual: unknown) {
	return fail("STALE_READ", "The file changed after it was read. Read the file again before editing.", {
		path,
		next: "Read the file again, then create a new edit operation.",
		...(typeof expected === "string" && { expected }),
		...(typeof actual === "string" && { actual }),
	});
}

export function mapEditError(error: FsError) {
	return error.code === "changed-during-read"
		? staleRead(error.path, error.details?.expected, error.details?.actual)
		: mapFsError(error, { notFound: "file" });
}

/** 进入修改队列后，用当前快照校验观测版本，再对原文执行全部替换。 */
export function prepareEdit(snapshot: MutationSnapshot, observation: FileObservations, edits: readonly EditReplacement[]) {
	const path = snapshot.target.displayPath;
	if (!snapshot.exists) return fail("FILE_NOT_FOUND", "File does not exist.", { path });
	const file = decodeText(snapshot, path);
	if (!file.ok) return mapFsError(file.error, { notFound: "file" });
	const expected = observation.get(snapshot.target);
	if (!expected) return fail("READ_REQUIRED", "Read the file before editing it.", {
		path, next: "Read the file, then create a new edit operation.",
	});
	if (expected.hash !== snapshot.hash) return staleRead(path, expected.hash, snapshot.hash);

	const { text, hasBom } = file.value;
	const matches = validateReplacements(text, edits, path);
	if (isFailed(matches)) return matches;
	const chunks: string[] = [];
	const changedRanges: MutationLineRange[] = [];
	let cursor = 0, outputLine = 1;
	for (const { start, end, replacement } of matches) {
		const unchanged = text.slice(cursor, start);
		const inserted = adaptLineEndings(text, start, end, replacement.new);
		chunks.push(unchanged, inserted);
		const startLine = outputLine + countLineFeeds(unchanged);
		outputLine = startLine + countLineFeeds(inserted);
		const previous = changedRanges.at(-1);
		if (previous && startLine <= previous.endLine + 1) previous.endLine = outputLine;
		else changedRanges.push({ startLine, endLine: outputLine });
		cursor = end;
	}
	chunks.push(text.slice(cursor));
	return { before: text, content: chunks.join(""), hasBom, replacements: matches.length, changedRanges,
		old_version: snapshot.hash, old_size_bytes: snapshot.sizeBytes };
}

function adaptLineEndings(text: string, start: number, end: number, replacement: string): string {
	if (!replacement.includes("\n")) return replacement;
	let next = text.indexOf("\n", start);
	let current = next === -1 ? text.lastIndexOf("\n") : next;
	if (current === -1) return replacement;
	// 逐个沿用匹配范围内的换行，新增行沿用最后一种。单行匹配使用所在行的换行。
	return replacement.replace(/\r?\n/gu, () => {
		if (next !== -1 && next < end) {
			current = next;
			next = text.indexOf("\n", next + 1);
		}
		return text[current - 1] === "\r" ? "\r\n" : "\n";
	});
}
