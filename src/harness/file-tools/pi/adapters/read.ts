import type { FileToolsInvocation } from "../../runtime/host.ts";
import { readFile } from "../../read/command.ts";
import type { InlineImageProcessor } from "../../read/ports.ts";
import type { PdfDocumentSource } from "../../../media/pdf-types.ts";
import type { ReadFileSuccess, ReadParams } from "../../read/types.ts";
import { isFailed, type FailedResult } from "../../shared/result.ts";
import { parseSkillPath, type SkillPath } from "../../../skill-context/resources.ts";
import type { LspFileOperations } from "../../../lsp/file-operations.ts";
import { createReadStructureSource } from "../ports/read-structure.ts";

export async function executeRead(params: ReadParams, opened: FileToolsInvocation, lsp: LspFileOperations | undefined) {
	const skill = params.path.startsWith("skill://") ? parseSkillPath(params.path) : undefined;
	const result = await readFile(
		params,
		{
			...opened,
			image: lazyInlineImageProcessor,
			pdf: lazyPdfDocumentSource,
			structure: createReadStructureSource(opened, lsp),
		},
	);
	if (skill?.kind === "skill") applySkillResolution(result, skill);
	return result;
}

const lazyInlineImageProcessor: InlineImageProcessor = {
	async process(input) {
		const { createInlineImageProcessor } = await import("../ports/read-image.ts");
		return await createInlineImageProcessor().process(input);
	},
};

const lazyPdfDocumentSource: PdfDocumentSource = {
	async open(input) {
		const { createPdfDocumentSource } = await import("../../../media/pdf.ts");
		return await createPdfDocumentSource().open(input);
	},
};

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
