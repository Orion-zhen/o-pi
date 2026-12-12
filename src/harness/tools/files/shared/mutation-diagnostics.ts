import type { TargetRef } from "../../../workspace/filesystem/contracts/path.ts";
import type { LspMutationBaseline as DiagnosticSnapshot, LspDiagnosticsSummary as DiagnosticsSummary, MutationLineRange } from "../../../workspace/lsp/types.ts";

/** 所有文件 mutation 共用的尽力而为诊断生命周期。 */
export interface MutationDiagnosticsSource {
	beforeMutation(target: TargetRef): Promise<DiagnosticSnapshot | undefined>;
	afterMutation(input: {
		readonly target: TargetRef;
		readonly content: string;
		readonly created: boolean;
		readonly changedRanges?: readonly MutationLineRange[];
		readonly baseline?: DiagnosticSnapshot;
	}): Promise<DiagnosticsSummary | undefined>;
}

export async function captureMutationDiagnostics(
	source: MutationDiagnosticsSource | undefined,
	target: TargetRef,
): Promise<DiagnosticSnapshot | undefined> {
	try {
		return await source?.beforeMutation(target);
	} catch {
		return undefined;
	}
}

export async function collectMutationDiagnostics(
	source: MutationDiagnosticsSource | undefined,
	input: Parameters<MutationDiagnosticsSource["afterMutation"]>[0],
): Promise<DiagnosticsSummary | undefined> {
	try {
		return await source?.afterMutation(input);
	} catch {
		return undefined;
	}
}
