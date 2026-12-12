import type { LspFileOperations } from "../../../../workspace/lsp/file-operations.ts";
import { editFile } from "../../edit/command.ts";
import { writeFile } from "../../write/command.ts";
import type { FileToolsInvocation } from "../../runtime/host.ts";
import type { FileCall } from "../calls.ts";
import { bindFileLsp } from "../mutation/lsp.ts";
import type { MutationBatchInvocation } from "../mutation/batch.ts";
import { createMutationProgress, type MutationProgressCallback } from "../mutation/progress.ts";

export function executeMutation(
	call: Extract<FileCall, ["write" | "edit", unknown]>,
	opened: FileToolsInvocation,
	lsp: LspFileOperations | undefined,
	onUpdate: MutationProgressCallback | undefined,
	batch: MutationBatchInvocation | undefined,
) {
	const progress = createMutationProgress(onUpdate);
	const context = {
		...opened,
		...(lsp && { diagnostics: bindFileLsp(opened, lsp).diagnostics(progress, batch) }),
	};
	if (call[0] === "write") {
		return writeFile(call[1], {
			...context,
			onPrepared: (diff) => progress.prepared({ status: "writing", diff }),
		});
	}
	return editFile(call[1], {
		...context,
		onPrepared: ({ diff, replacements }) => progress.prepared({ status: "editing", diff, replacements }),
	});
}
