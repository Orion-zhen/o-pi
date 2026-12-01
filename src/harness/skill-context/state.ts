import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { SKILL_CONTEXT_ENTRY, type SkillLoadEntry } from "./types.ts";

/** 每个名称只保留当前分支上最后一条有效的披露记录。 */
export function loadedSkillsByName(branch: readonly SessionEntry[]): Map<string, SkillLoadEntry> {
	const loads = new Map<string, SkillLoadEntry>();
	for (const entry of branch) {
		if (entry.type === "custom" && entry.customType === SKILL_CONTEXT_ENTRY && isSkillLoadEntry(entry.data)) {
			loads.set(entry.data.name, entry.data);
		}
	}
	return loads;
}

function isSkillLoadEntry(value: unknown): value is SkillLoadEntry {
	if (typeof value !== "object" || value === null) return false;
	const entry = value as Partial<SkillLoadEntry>;
	return typeof entry.name === "string"
		&& (entry.remoteWorkspace === undefined || typeof entry.remoteWorkspace === "string")
		&& typeof entry.root === "string"
		&& typeof entry.path === "string"
		&& typeof entry.contentHash === "string"
		&& (entry.scope === "user" || entry.scope === "project" || entry.scope === "temporary")
		&& (entry.loadedBy === "manual" && entry.toolCallId === undefined
			|| entry.loadedBy === "agent" && typeof entry.toolCallId === "string");
}
