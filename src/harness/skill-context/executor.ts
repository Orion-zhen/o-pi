import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadSkill } from "./loader.ts";
import { findVisibleToolCallIds } from "../prune/prune.ts";
import { appendSkillLoad, loadedSkillsByName } from "./state.ts";
import { type IndexedSkill, type SkillCandidate, type SkillLoadEntry, type SkillLoadResult } from "./types.ts";

type SkillSession = Pick<ExtensionContext["sessionManager"], "getBranch" | "buildSessionProjection">;
type Invocation = { loadedBy: "agent"; candidate: IndexedSkill; toolCallId: string }
	| { loadedBy: "manual"; candidate: SkillCandidate };

export class SkillLoadError extends Error {
	constructor(readonly code: "SKILL_NOT_FOUND" | "SKILL_NOT_LOADABLE" | "SKILL_PATH_USE_FILESYSTEM", message: string) {
		super(message);
		this.name = "SkillLoadError";
	}
}

export function findSkill<T extends SkillCandidate>(skills: readonly T[], name: string): T {
	const skill = skills.find(skill => skill.name === name);
	if (!skill) throw new SkillLoadError("SKILL_NOT_FOUND", `skill "${name}" was not found.`);
	return skill;
}

function notLoadable(name: string) {
	return new SkillLoadError("SKILL_NOT_LOADABLE", `skill "${name}" disables model invocation.`);
}

export async function executeSkillLoad(
	pi: Pick<ExtensionAPI, "appendEntry">,
	manager: SkillSession,
	invocation: Invocation,
): Promise<SkillLoadResult> {
	const { name, source, scope } = invocation.candidate;
	if (invocation.loadedBy === "agent" && invocation.candidate.disableModelInvocation) throw notLoadable(name);

	const { path, root, contentHash, body, disableModelInvocation } = await loadSkill(invocation.candidate);
	if (invocation.loadedBy === "agent" && disableModelInvocation) throw notLoadable(name);

	const entry: SkillLoadEntry = {
		name, path, root, scope, contentHash, loadedBy: invocation.loadedBy,
		...(source.id !== undefined && { sourceId: source.id }),
		...(invocation.loadedBy === "agent" && { toolCallId: invocation.toolCallId }),
	};
	const deduplicated = hasCurrentDisclosure(manager, entry);
	if (!deduplicated) appendSkillLoad(pi, entry);

	const logicalRoot = `skill://${name}`;
	const header = `<invoked_skill root="${logicalRoot}"/>`;
	const disclosed = deduplicated ? "" : body;
	return {
		content: disclosed ? `${header}\n\n${disclosed}` : header,
		details: { name, root: logicalRoot, scope, contentHash, loadedBy: invocation.loadedBy, deduplicated, chars: disclosed.length },
	};
}

function hasCurrentDisclosure(manager: SkillSession, skill: SkillLoadEntry): boolean {
	const branch = manager.getBranch();
	const current = loadedSkillsByName(branch).get(skill.name);
	if (!current || current.contentHash !== skill.contentHash || current.path !== skill.path || current.root !== skill.root
		|| current.sourceId !== skill.sourceId || current.scope !== skill.scope) return false;
	if (current.loadedBy === "manual") return true;
	if (current.toolCallId === undefined) return false;
	return findVisibleToolCallIds(manager.buildSessionProjection().messages, branch).has(current.toolCallId);
}
