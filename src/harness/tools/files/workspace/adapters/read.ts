import path from "node:path";
import { mergeCodeStructure } from "../../../../workspace/code-index/units/structure.ts";
import type { FileToolsInvocation } from "../../runtime/host.ts";
import { readFile } from "../../read/command.ts";
import type { ReadFileSuccess, ReadParams } from "../../read/types.ts";
import { isFailed, type FailedResult } from "../../shared/result.ts";
import { parseSkillPath, type SkillPath } from "../../../../context/skills/resources.ts";
import type { LspFileOperations } from "../../../../workspace/lsp/file-operations.ts";

export async function executeRead(params: ReadParams, opened: FileToolsInvocation, lsp: LspFileOperations | undefined) {
	const skill = params.path.startsWith("skill://") ? parseSkillPath(params.path) : undefined;
	const { nativeBridge, operation: { signal }, limits } = opened;
	const result = await readFile(params, {
		...opened,
		async analyze(file, content) {
			if (Buffer.byteLength(content) > limits.grep_ast_max_file_bytes || /\r(?!\n)/u.test(content)) return;
			const root = nativeBridge.rootIdentity.canonicalPath;
			const target = file.workspacePath === undefined ? undefined : nativeBridge.getNativeIdentity(file);
			const sourcePath = target ? path.relative(root, target.canonicalPath).replaceAll(path.sep, "/") : file.displayPath;
			const semantic = target && lsp ? await lsp.documentAnalysis({
				workspaceRoot: root, filePath: target.canonicalPath, content, signal,
			}).catch(() => undefined) : undefined;
			const { analyzeCodeFile } = await import("../../../../workspace/code-index/parser.ts");
			return mergeCodeStructure(await analyzeCodeFile(sourcePath, content, signal), semantic);
		},
	});
	if (skill?.kind === "skill") applySkillResolution(result, skill);
	return result;
}

function applySkillResolution(
	result: ReadFileSuccess | FailedResult,
	skill: SkillPath,
): void {
	if (isFailed(result)) {
		if (result.error.path !== undefined) result.error.path = skill.logicalPath;
		return;
	}
	result.path = skill.logicalPath;
	result.skill_resource = { skill: skill.skillName, path: skill.relativePath };
}
