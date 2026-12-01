import { CodeAction, CodeActionRequest, TextEdit, type Diagnostic } from "vscode-languageserver-protocol";
import type { LspFeatureSession } from "../protocol/features.ts";
import type { LspErrorDiagnostic } from "../types.ts";

/** 只展示唯一、已解析、单文件 quickfix 的标题，不执行编辑或命令。 */
export async function diagnosticHints(
	session: LspFeatureSession,
	uri: string,
	diagnostics: readonly Diagnostic[],
	errors: readonly LspErrorDiagnostic[],
	deadline: number,
	signal: AbortSignal,
): Promise<readonly (string | undefined)[]> {
	const provider = session.capabilities().codeActionProvider;
	if (provider === undefined || provider === false) return [];
	const hints: Array<string | undefined> = [];
	let requested = 0;
	for (const [index, item] of errors.entries()) {
		const matching = diagnostics.filter((diagnostic) => diagnostic.range.start.line === item.line - 1
			&& diagnostic.range.start.character === item.column - 1);
		const diagnostic = matching[0];
		const timeoutMs = deadline - Date.now();
		if (diagnostic === undefined) continue;
		if (requested >= 3 || timeoutMs <= 0 || signal.aborted) break;
		requested += 1;
		const actions = await session.request(CodeActionRequest.type, {
			textDocument: { uri }, range: diagnostic.range,
			context: { diagnostics: matching, only: ["quickfix"] },
		}, { signal, timeoutMs });
		if (actions.status !== "ok" || !Array.isArray(actions.value)) continue;
		const candidates = actions.value.flatMap((action) => {
			if (!isCodeAction(action) || action.disabled !== undefined || action.command !== undefined
				|| !(action.kind === "quickfix" || action.kind?.startsWith("quickfix.") === true)
				|| !simpleEdit(action, uri)) return [];
			const title = action.title.replace(/\s+/gu, " ").trim();
			return title.length === 0 || [...title].length > 160 ? [] : [title];
		});
		if (candidates.length === 1) hints[index] = candidates[0];
	}
	return hints;
}

function isCodeAction(value: unknown): value is CodeAction {
	// 协议库检查 documentChanges 时可能抛错，而不是返回 false。
	try {
		return CodeAction.is(value);
	} catch (error) {
		if (error instanceof TypeError) return false;
		throw error;
	}
}

function simpleEdit({ edit }: CodeAction, uri: string): boolean {
	if (!edit) return false;
	let count = 0;
	function accept(edits: unknown): boolean {
		if (!Array.isArray(edits)) return false;
		count += edits.length;
		return count <= 4 && edits.every(value => TextEdit.is(value) && value.newText.length <= 2048);
	}
	if (edit.changes !== undefined) {
		if (typeof edit.changes !== "object" || edit.changes === null || Array.isArray(edit.changes)) return false;
		for (const [target, edits] of Object.entries(edit.changes)) {
			if (target !== uri || !accept(edits)) return false;
		}
	}
	for (const change of edit.documentChanges ?? []) {
		if ("kind" in change || change.textDocument.uri !== uri || !accept(change.edits)) return false;
	}
	return count > 0;
}
