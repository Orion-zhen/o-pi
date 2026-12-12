import type { EntryWriter } from "../session/contracts.ts";
import { Type } from "typebox";
import { executeSkillLoad, findSkill, SkillLoadError } from "../context/skills/executor.ts";
import type { IndexedSkill, SkillLoadDetails, SkillToolErrorDetails } from "../context/skills/types.ts";
import type { ToolTelemetry } from "../observability/telemetry/types.ts";
import { workspaceRegistrar, type AddWorkspaceTool, type ToolTelemetrySink } from "./register.ts";

const skillParameters = Type.Object(
	{
		name: Type.String({
			minLength: 1,
			description: "Skill name from <skills>.",
		}),
	},
	{ additionalProperties: false },
);

type SkillToolDetails = SkillLoadDetails | SkillToolErrorDetails;

/** 模型只能加载当前索引中允许调用的技能。 */
export function bindSkillTool(add: AddWorkspaceTool, appendEntry: EntryWriter["appendEntry"], telemetry: ToolTelemetrySink | undefined, skills: (ctx: { isProjectTrusted(): boolean }) => IndexedSkill[]) {
	const registerTool = workspaceRegistrar(add, telemetry);
	registerTool({
		tool: {
			name: "skill",
			exposure: "model-only",
			label: "skill",
			description: "Load one model-invocable skill by name.",
			promptSnippet: "load one indexed skill",
			parameters: skillParameters,
			async execute(toolCallId, params, _signal, _onUpdate, ctx) {
				try {
					if (params.name.startsWith("skill://")) {
						throw new SkillLoadError(
							"SKILL_PATH_USE_FILESYSTEM",
							`Use a filesystem tool with path "${params.name}" instead.`,
						);
					}
					const result = await executeSkillLoad({ appendEntry }, ctx.sessionManager, {
						loadedBy: "agent", toolCallId, candidate: findSkill(skills(ctx), params.name),
					});
					return { content: [{ type: "text", text: result.content }], details: result.details };
				} catch (error) {
					const message = error instanceof Error ? error.message : "skill loading failed.";
					const details: SkillToolErrorDetails = {
						status: "failed",
						error: {
							code: error instanceof SkillLoadError ? error.code : "SKILL_INVALID",
							message,
						},
					};
					return { content: [{ type: "text", text: `<error tool="skill">${escapeXml(message)}</error>` }], details, isError: true };
				}
			},
		},
		telemetry: {
			input: ({ name }) => ({ fields: { skill: name } }),
			result: (details) =>
				"deduplicated" in details
					? {
							fields: {
								skill: details.name,
								scope: details.scope,
								loaded_by: details.loadedBy,
								content_hash: details.contentHash,
								deduplicated: details.deduplicated,
							},
						}
					: { fields: { status: "failed" } },
		} satisfies ToolTelemetry<{ name: string }, SkillToolDetails>,
	});
}

function escapeXml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
