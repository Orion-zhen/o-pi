import type { SkillLoadDetails } from "../../../harness/context/skills/types.ts";

export const skillLoaders: Record<SkillLoadDetails["loadedBy"], string> = { manual: "手动引用", agent: "模型调用" };
export const skillScopes: Record<SkillLoadDetails["scope"], string> = { user: "用户技能", project: "项目技能", temporary: "临时技能" };
