import type { FileToolsInvocation } from "../../runtime/host.ts";
import { readFile } from "../../read/command.ts";
import { withPdf } from "../../../../platform/media/pdf.ts";
import type { ReadFileSuccess, ReadParams } from "../../read/types.ts";
import { isFailed, type FailedResult } from "../../shared/result.ts";
import { parseSkillPath, type SkillPath } from "../../../../context/skills/resources.ts";
import type { LspFileOperations } from "../../../../workspace/lsp/file-operations.ts";
import { createReadStructureSource } from "../ports/read-structure.ts";

export async function executeRead(params: ReadParams, opened: FileToolsInvocation, lsp: LspFileOperations | undefined) {
	const skill = params.path.startsWith("skill://") ? parseSkillPath(params.path) : undefined;
	const result = await readFile(
		params,
		{
			...opened,
			async processImage(bytes, mimeType, signal) {
				const { processInlineImage } = await import("../ports/read-image.ts");
				return processInlineImage(bytes, mimeType, signal);
			},
			withPdf,
			structure: createReadStructureSource(opened, lsp),
		},
	);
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
