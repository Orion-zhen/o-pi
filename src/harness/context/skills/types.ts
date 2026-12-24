import type { SourceInfo } from "../../workspace/resources/source.ts";

export interface Skill extends SourceInfo {
	name: string;
	description: string;
	disableModelInvocation: boolean;
}

/** 仅宿主可见的会话记录，用于重建当前分支的技能资源权限。 */
export const SKILL_CONTEXT_ENTRY = "o-pi:skill-load";

/** 手动技能披露使用模型可见的自定义消息，并由专用渲染器展示。 */
export const SKILL_CONTEXT_MESSAGE = "o-pi:skill";

/** 发现时绑定来源，加载时从该来源读取原件。 */
export interface IndexedSkill extends Skill {
	readonly source: {
		readonly id?: string;
		readOriginal(path: string): Promise<{ path: string; root: string; fallbackName: string; content: string }>;
	};
}

/** 只追加的披露记录；仅保存资源授权和去重所需字段。 */
export type SkillLoadEntry = {
	readonly remoteWorkspace?: string;
	name: string;
	path: string;
	root: string;
	contentHash: string;
	scope: Skill["scope"];
} & ({ loadedBy: "manual"; toolCallId?: never } | { loadedBy: "agent"; toolCallId: string });

export interface SkillLoadDetails {
	name: string;
	root: string;
	contentHash: string;
	scope: Skill["scope"];
	loadedBy: SkillLoadEntry["loadedBy"];
	deduplicated: boolean;
	chars: number;
}

export function isSkillLoadDetails(value: unknown): value is SkillLoadDetails {
	if (typeof value !== "object" || value === null) return false;
	return "name" in value && typeof value.name === "string"
		&& "root" in value && typeof value.root === "string"
		&& "contentHash" in value && typeof value.contentHash === "string"
		&& "scope" in value && (value.scope === "user" || value.scope === "project" || value.scope === "temporary")
		&& "loadedBy" in value && (value.loadedBy === "manual" || value.loadedBy === "agent")
		&& "deduplicated" in value && typeof value.deduplicated === "boolean"
		&& "chars" in value && typeof value.chars === "number";
}

export interface SkillLoadResult {
	content: string;
	details: SkillLoadDetails;
}

type SkillErrorCode = "SKILL_NOT_FOUND" | "SKILL_NOT_LOADABLE" | "SKILL_PATH_USE_FILESYSTEM" | "SKILL_INVALID";

export class SkillLoadError extends Error {
	constructor(readonly code: SkillErrorCode, message: string) {
		super(message);
		this.name = "SkillLoadError";
	}
}

export interface SkillToolErrorDetails {
	status: "failed";
	error: { code: SkillErrorCode; message: string };
}
