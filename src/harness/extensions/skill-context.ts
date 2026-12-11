import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { registerSkillStatus, registerSkillInput } from "../skill-context/commands.ts";
import { executeSkillLoad, findSkill, SkillLoadError } from "../skill-context/executor.ts";
import { indexedSkills, selectSkills } from "../skill-context/loader.ts";
import type { IndexedSkill, ProjectSkillIndex, SkillLoadDetails, SkillToolErrorDetails } from "../skill-context/types.ts";
import type { ToolTelemetry } from "../telemetry/types.ts";
import { workspaceRegistrar, type AddWorkspaceTool, type ToolTelemetrySink } from "./register-tool.ts";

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

/** 注册模型与手动技能披露，并维护分支内的资源权限。 */
export default function skillContextExtension(pi: ExtensionAPI, telemetry?: ToolTelemetrySink, project?: ProjectSkillIndex): void {
	registerSkillInput(pi, project);
	let modelSkills: IndexedSkill[] = [];
	pi.on("before_agent_start", event => { modelSkills = indexedSkills(event.systemPromptOptions.skills); });
	registerSkillStatus(pi);
	bindSkillTool(tool => pi.registerTool(tool), (type, data) => pi.appendEntry(type, data), telemetry, project, () => modelSkills);
}

export function bindSkillTool(add: AddWorkspaceTool, appendEntry: ExtensionAPI["appendEntry"], telemetry: ToolTelemetrySink | undefined, project: ProjectSkillIndex | undefined, skills: () => IndexedSkill[]) {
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
					const candidates = selectSkills(skills(), ctx, project);
					const result = await executeSkillLoad({ appendEntry }, ctx.sessionManager, {
						loadedBy: "agent", toolCallId, candidate: findSkill(candidates, params.name),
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
