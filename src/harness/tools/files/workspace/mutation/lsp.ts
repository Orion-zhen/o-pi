import path from "node:path";
import { workspaceRelativePath } from "../../../../workspace/lsp/protocol/uri.ts";
import type { AnalyzeCode, PrepareCodeAnalysis } from "../../../../workspace/code-index/types.ts";
import type { LspDiagnosticsSummary } from "../../../../workspace/lsp/types.ts";
import type { LspFileOperations, LspMutationInput } from "../../../../workspace/lsp/file-operations.ts";
import type { FileToolsInvocation } from "../../runtime/host.ts";
import type { MutationDiagnosticsSource } from "../../shared/mutation-diagnostics.ts";
import type { MutationBatchInvocation } from "./batch.ts";
import type { MutationPostProcessObserver } from "./progress.ts";

/** 每次调用只绑定一次路径边界。增强失败由命令的可选增强边界处理。 */
export function bindFileLsp(invocation: FileToolsInvocation, lsp: LspFileOperations) {
	const bridge = invocation.nativeBridge;
	const root = bridge.rootIdentity;
	const prepareCodeAnalysis: PrepareCodeAnalysis = async (input) => {
		if (input.signal?.aborted === true) return;
		const paths = input.paths.filter(isWorkspaceLogicalPath);
		if (paths.length === 0) return;
		await lsp.prepareCodeAnalysis({ ...input, root: root.nativePath, paths });
	};
	const analyzeCode: AnalyzeCode = async (input) => {
		if (input.signal?.aborted === true || input.targets.some((target) => !isWorkspaceLogicalPath(target.path))) return undefined;
		return lsp.codeAnalysis({
			...input,
			root: root.nativePath,
			async load(relativePath) {
				const document = await input.load(relativePath);
				if (document === undefined) return undefined;
				const filePath = path.resolve(root.nativePath, relativePath);
				// Windows 的盘符相对路径也可能跳出根，必须校验解析后的结果。
				if (workspaceRelativePath(root.nativePath, filePath) === undefined) return undefined;
				return { ...document, filePath };
			},
		});
	};
	return { prepareCodeAnalysis, analyzeCode, diagnostics };

	async function filterRelated(result: LspDiagnosticsSummary | undefined): Promise<LspDiagnosticsSummary | undefined> {
		if (result?.related === undefined) return result;
		const related = [];
		for (const diagnostic of result.related) {
			if (!isWorkspaceLogicalPath(diagnostic.path)) continue;
			const file = await invocation.filesystem.paths.resolveExisting(diagnostic.path, { expected: "file", followFinalSymlink: false });
			if (!file.ok || file.value.workspacePath === undefined) continue;
			const visibility = await invocation.filesystem.visibility.evaluate(file.value, "search");
			if (visibility.ok && !visibility.value.ignored) related.push(diagnostic);
		}
		const { related: _related, ...summary } = result;
		return related.length === 0 ? summary : { ...summary, related };
	}

	function diagnostics(progress: MutationPostProcessObserver, batch?: MutationBatchInvocation): MutationDiagnosticsSource {
		return {
			async beforeMutation(file) {
				if (file.workspacePath === undefined) return undefined;
				const target = bridge.getNativeIdentity(file);
				return target === undefined ? undefined : lsp.beforeMutation({
					workspaceRoot: root.canonicalPath, filePath: target.canonicalPath,
				});
			},
			async afterMutation(input) {
				const target = input.target.workspacePath === undefined ? undefined : bridge.getNativeIdentity(input.target);
				if (!target) {
					progress.lspCompleted(undefined);
					return undefined;
				}
				const lspInput: LspMutationInput = {
					workspaceRoot: root.canonicalPath,
					filePath: target.canonicalPath,
					content: input.content,
					created: input.created,
					...(input.changedRanges !== undefined && { changedRanges: input.changedRanges }),
					...(input.baseline === undefined ? {} : { baseline: input.baseline }),
				};
				progress.lspStarted();
				let result: LspDiagnosticsSummary | undefined;
				try {
					const diagnostics = batch !== undefined
						? await batch.lsp(lspInput)
						: await lsp.afterMutation(lspInput);
					result = await filterRelated(diagnostics);
					return result;
				} finally {
					progress.lspCompleted(result);
				}
			},
		};
	}

	function isWorkspaceLogicalPath(value: string): boolean {
		if (path.isAbsolute(value) || /^[a-z][a-z0-9+.-]*:\/\//iu.test(value)) return false;
		return value.split(path.sep).join("/").split("/").every(segment => segment !== "..");
	}
}
