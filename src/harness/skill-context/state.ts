import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { SKILL_CONTEXT_ENTRY, type SkillLoadEntry } from "./types.ts";

/** 追加分支只读取新增条目，切换分支或会话时从当前叶节点重建。 */
export class SkillBranchState {
	private sessionId: string | undefined;
	private leafId: string | null = null;
	private readonly loads = new Map<string, SkillLoadEntry>();

	read(manager: Pick<ExtensionContext["sessionManager"], "getSessionId" | "getLeafId" | "getEntry">): ReadonlyMap<string, SkillLoadEntry> {
		const sessionId = manager.getSessionId();
		if (sessionId !== this.sessionId) {
			this.loads.clear();
			this.leafId = null;
			this.sessionId = sessionId;
		}
		const leaf = manager.getLeafId();
		const pending: SessionEntry[] = [];
		let cursor = leaf;
		while (cursor !== null && cursor !== this.leafId) {
			const entry = manager.getEntry(cursor);
			if (entry === undefined) throw new Error(`Missing session entry: ${cursor}`);
			pending.push(entry);
			cursor = entry.parentId;
		}
		if (cursor !== this.leafId) this.loads.clear();
		applySkillLoads(this.loads, pending.reverse());
		this.leafId = leaf;
		return this.loads;
	}
}

function applySkillLoads(loads: Map<string, SkillLoadEntry>, entries: SessionEntry[]) {
	for (const entry of entries) {
		if (entry.type === "custom" && entry.customType === SKILL_CONTEXT_ENTRY && isStoredSkill(entry.data)) {
			const { remoteWorkspace, ...skill } = entry.data;
			loads.set(skill.name, remoteWorkspace === undefined ? skill : { ...skill, sourceId: remoteWorkspace });
		}
	}
	return loads;
}

/** 返回当前分支中每个精确技能名称最后披露的版本。 */
export function loadedSkillsByName(branchEntries: SessionEntry[]): Map<string, SkillLoadEntry> {
	return applySkillLoads(new Map(), branchEntries);
}

/** 会话文件沿用原字段名，运行时只按技能来源路由。 */
type StoredSkill = Omit<SkillLoadEntry, "sourceId"> & { remoteWorkspace?: string };

export function appendSkillLoad(pi: Pick<ExtensionAPI, "appendEntry">, { sourceId, ...skill }: SkillLoadEntry) {
	pi.appendEntry(SKILL_CONTEXT_ENTRY, sourceId === undefined ? skill : { ...skill, remoteWorkspace: sourceId });
}

function isStoredSkill(value: unknown): value is StoredSkill {
	if (typeof value !== "object" || value === null) return false;
	const entry = value as Partial<StoredSkill>;
	return typeof entry.name === "string"
		&& (entry.remoteWorkspace === undefined || typeof entry.remoteWorkspace === "string")
		&& typeof entry.root === "string"
		&& typeof entry.path === "string"
		&& typeof entry.contentHash === "string"
		&& (entry.scope === "user" || entry.scope === "project" || entry.scope === "temporary")
		&& (entry.loadedBy === "agent" || entry.loadedBy === "manual")
		&& (entry.toolCallId === undefined || typeof entry.toolCallId === "string");
}
