import type { AgentToolUpdateCallback } from "@earendil-works/pi-agent-core";
import { CODEMODE_DOCS_PATH, scriptNamespaces, toCodemodeDeclaration, type ScriptContext, type CodemodeToolInput, type CodemodeToolDetails } from "../codemode/tool.ts";
import { CODEMODE_DESCRIPTION, codemodeSection, type DiscoveryNamespace } from "@earendil-works/pi-codemode/discovery";
import { CODEMODE_SOURCE_GRAMMAR } from "@earendil-works/pi-codemode/source";
import type { ToolInfo } from "./directory.ts";
import { Type } from "typebox";

const parameters = Type.Object({ code: Type.String({ description: "Raw JavaScript source." }) });

export function scriptSection(tools: ToolInfo[], direct: ReadonlySet<string>, pending: DiscoveryNamespace[], budget: number) {
	return codemodeSection({
		namespaces: scriptNamespaces(tools, pending),
		tools: tools.filter(t => t.exposure !== "deferred").map(toCodemodeDeclaration),
	}, budget, direct);
}

export function scriptTool(context: (id: string) => ScriptContext) {
	return {
		name: "codemode", label: "codemode", parameters, exposure: "model-only" as const,
		description: `${CODEMODE_DESCRIPTION}\n\`models\`: classifiers and image generation. Script reference: ${CODEMODE_DOCS_PATH}`,
		promptGuidelines: ["Use codemode to batch independent tool calls (Promise.allSettled), chain them, or filter large output, instead of many separate calls."],
		constrainedSampling: { type: "grammar" as const, variants: { openai_lark: CODEMODE_SOURCE_GRAMMAR } },
		async execute(id: string, input: CodemodeToolInput, signal: AbortSignal | undefined, update: AgentToolUpdateCallback<CodemodeToolDetails> | undefined) {
			const ctx = context(id);
			const { executeCodemode } = await import("../codemode/execute.ts");
			return executeCodemode(id, input, signal, update, ctx);
		},
	};
}
