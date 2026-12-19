import { FileSystemError } from "../../../../workspace/filesystem/contracts/result.ts";
import type { LspFileOperations } from "../../../../workspace/lsp/file-operations.ts";
import { mapEditError, prepareEdit } from "../../edit/command.ts";
import type { EditSuccess } from "../../edit/types.ts";
import type { WriteSuccess } from "../../write/types.ts";
import type { FileToolsInvocation } from "../../runtime/host.ts";
import { fail, isFailed, mapFsError, type FailedResult, type ToolOutcome } from "../../shared/result.ts";
import { generateDiffString } from "../../shared/display-diff.ts";
import type { FileCall } from "../calls.ts";
import { bindFileLsp } from "../mutation/lsp.ts";
import type { MutationBatchInvocation } from "../mutation/batch.ts";
import { createMutationProgress, type MutationProgressCallback } from "../mutation/progress.ts";

const encoder = new TextEncoder();
const bom = encoder.encode("\uFEFF");
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

class PreparationError extends Error {
	constructor(readonly result: FailedResult) {
		super(result.error.message);
	}
}

function sizeError(path: string, limit: number, size: number) {
	return fail("OUTPUT_LIMIT_EXCEEDED", "File exceeds the configured byte limit.", { path, details: { limit, size } });
}

export async function executeMutation(
	call: Extract<FileCall, ["write" | "edit", unknown]>,
	opened: FileToolsInvocation,
	lsp: LspFileOperations | undefined,
	onUpdate: MutationProgressCallback | undefined,
	batch: MutationBatchInvocation | undefined,
): Promise<ToolOutcome<WriteSuccess | EditSuccess>> {
	const { filesystem, limits, observation } = opened;
	const [tool, params] = call;
	const maxBytes = tool === "write" ? limits.write_max_file_bytes : limits.edit_max_file_bytes;
	const inputSize = tool === "write" ? Buffer.byteLength(params.content) : undefined;
	if (inputSize !== undefined && inputSize > maxBytes) return sizeError(params.path, maxBytes, inputSize);
	const resolved = await filesystem.paths.resolveTarget(params.path);
	if (!resolved.ok) return mapFsError(resolved.error, { notFound: tool === "edit" ? "file" : "path" });
	if (tool === "write" && resolved.value.workspacePath === ".") {
		return fail("INVALID_PATH", "Target must be a file path, not the current directory.", { path: params.path });
	}

	const progress = createMutationProgress(onUpdate);
	const diagnostics = lsp && bindFileLsp(opened, lsp).diagnostics(progress, batch);
	const options = { createParents: tool === "write", maxBytes };
	const mutation = await filesystem.mutations.run(resolved.value, options, async snapshot => {
		const { target } = snapshot;
		const change = tool === "edit" ? prepareEdit(snapshot, observation, params.edits)
			: { before: snapshot.exists ? decoder.decode(snapshot.bytes) : "", content: params.content };
		if (isFailed(change)) throw new PreparationError(change);
		const { before, content } = change;
		const edit = "replacements" in change ? change : undefined;
		const prefix = edit?.hasBom ? bom.length : 0;
		const size = inputSize ?? Buffer.byteLength(content) + prefix;
		if (size > maxBytes) throw new PreparationError(sizeError(target.displayPath, maxBytes, size));
		const rendered = generateDiffString(before, content);
		const bytes = new Uint8Array(size);
		if (prefix) bytes.set(bom);
		encoder.encodeInto(content, bytes.subarray(prefix));
		progress.prepared(edit ? { status: "editing", diff: rendered.diff, replacements: edit.replacements }
			: { status: "writing", diff: rendered.diff });
		const baseline = await diagnostics?.beforeMutation(target).catch(() => undefined);
		return { bytes, prepared: { content, edit, rendered, baseline } };
	}).catch((error: unknown) => {
		if (error instanceof PreparationError) return error.result;
		if (error instanceof FileSystemError) return tool === "edit" ? mapEditError(error.error) : mapFsError(error.error);
		throw error;
	});
	if (isFailed(mutation)) return mutation;
	const { receipt, prepared: { content, edit, rendered, baseline } } = mutation;
	const path = receipt.target.displayPath;
	const result: EditSuccess | WriteSuccess = edit ? {
		status: "applied", path, replacements: edit.replacements, ...rendered,
		old_version: edit.old_version, new_version: receipt.hash,
		old_size_bytes: edit.old_size_bytes, new_size_bytes: receipt.sizeBytes,
	} : {
		status: "written", path, bytes: receipt.sizeBytes, action: receipt.created ? "create" : "modify",
		...(receipt.before && { before_version: receipt.before.hash, before_size_bytes: receipt.before.sizeBytes }),
		after_version: receipt.hash, after_size_bytes: receipt.sizeBytes, ...rendered,
	};
	// 提交已经成功，诊断失败不能让调用方重试写入。
	const summary = await diagnostics?.afterMutation(receipt.target, {
		content, created: receipt.created,
		...(edit && { changedRanges: edit.changedRanges }),
		...(baseline !== undefined && { baseline }),
	}).catch(() => undefined);
	if (summary !== undefined) result.lsp = { diagnostics: summary };
	return result;
}
