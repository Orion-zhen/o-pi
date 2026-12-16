import type { RemoteWorkspace } from "../../../workspace/remote/workspace.ts";
import { fileSource, resourceSource } from "../../../workspace/resources/source.ts";
import type { WorkspaceResources } from "../../../context/resources/catalog.ts";
import { parseSkillFile, SkillFrontmatterError } from "../../../context/skills/frontmatter.ts";
import type { IndexedSkill } from "../../../context/skills/types.ts";

/** 只索引远端技能头部，加载时再读取原件。 */
export class RemoteProjectSkills {
	get id() { return this.workspace.skillSourceId; }
	private candidates = new Map<string, IndexedSkill>();

	constructor(private readonly workspace: Pick<RemoteWorkspace, "skillSourceId" | "readSkill" | "skillHeaders" | "paths">) {}

	select(local: IndexedSkill[], trusted: boolean): IndexedSkill[] {
		if (!trusted) return local;
		return [...this.candidates.values(), ...local.filter(skill => !this.candidates.has(skill.name))];
	}

	async discover(resources: WorkspaceResources) {
		const found = new Map<string, IndexedSkill>();
		for (const { path: file, content } of await this.workspace.skillHeaders()) {
			try {
				const { name, description, disableModelInvocation } = parseSkillFile(content, this.workspace.paths.basename(this.workspace.paths.dirname(file)));
				const source = resourceSource(file, "project", true);
				const existing = found.get(name);
				if (existing) {
					resources.conflict("skills", name, resourceSource(existing.path, "project", true), source);
					continue;
				}
				found.set(name, { name, description, disableModelInvocation, path: file, scope: "project", source: this });
				const local = resources.skills.get(name);
				if (local) resources.conflict("skills", name, source, fileSource(local));
			} catch (error) {
				if (!(error instanceof SkillFrontmatterError)) throw error;
				resources.diagnostics.push({ type: "warning", path: file, message: error.message });
			}
		}
		this.candidates = found;
	}

	async readOriginal(file: string) {
		const root = this.workspace.paths.dirname(file);
		return { path: file, root, fallbackName: this.workspace.paths.basename(root), content: new TextDecoder().decode(await this.workspace.readSkill(file)) };
	}

	clear() { this.candidates.clear(); }
}
