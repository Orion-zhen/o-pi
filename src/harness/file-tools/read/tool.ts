import { presentReadResult } from "../pi/present-read.ts";
import { formatErrorModelResult } from "../pi/model-output.ts";
import { isFailed } from "../shared/result.ts";
import type { FileWorkspace } from "../pi/workspace.ts";
import type { FileContext } from "../pi/routes.ts";

import type { ReadParams } from "./types.ts";
import { readParameters } from "./schema.ts";
import { readOutputSchema } from "../pi/read-output.ts";

export const readDeclaration = {
	name: "read",
	label: "read",
	description: "Read one text, image or PDF file.",
	promptSnippet: "read one file",
	parameters: readParameters,
	outputSchema: readOutputSchema,
};

export async function executeSessionRead(workspace: FileWorkspace, ctx: FileContext, params: ReadParams, signal?: AbortSignal) {
	const result = await workspace.execute(ctx, ["read", params], signal);
	if (isFailed(result)) return { isError: true, content: [{ type: "text" as const, text: formatErrorModelResult(result) }], details: result };
	return presentReadResult(result);
}
