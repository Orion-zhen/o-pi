import { isRecord } from "../../../harness/platform/record.ts";
import type { SkillLoadDetails } from "../../../harness/context/skills/types.ts";

export const skillLoaders: Record<SkillLoadDetails["loadedBy"], string> = { manual: "手动引用", agent: "模型调用" };
export const skillScopes: Record<SkillLoadDetails["scope"], string> = { user: "用户技能", project: "项目技能", temporary: "临时技能" };

export function skillMarkdown(content: unknown, details: SkillLoadDetails) {
	if (details.deduplicated) return "";
	const text = typeof content === "string" ? content : Array.isArray(content)
		? content.flatMap((block: unknown) => isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n") : "";
	const boundary = `<invoked_skill root="${details.root}"/>`;
	return text.startsWith(boundary) ? text.slice(boundary.length).replace(/^\r?\n\r?\n/, "") : text;
}
