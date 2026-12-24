import type { RemoteWorkspace } from "../../../workspace/remote/workspace.ts";
import type { WorkspaceResources } from "../../../context/resources/catalog.ts";
import { parseSkillFile } from "../../../context/skills/frontmatter.ts";
import { SkillLoadError, type IndexedSkill } from "../../../context/skills/types.ts";

type SkillWorkspace = Pick<RemoteWorkspace, "skillSourceId" | "readSkill" | "skillHeaders" | "paths">;

/** 只索引远端技能头部，加载时再读取原件。 */
export async function discoverRemoteSkills(workspace: SkillWorkspace, resources: WorkspaceResources) {
	const { paths } = workspace;
	const source = {
		id: workspace.skillSourceId,
		async readOriginal(path: string) {
			const root = paths.dirname(path);
			return { path, root, fallbackName: paths.basename(root), content: new TextDecoder().decode(await workspace.readSkill(path)) };
		},
	};
	const skills: IndexedSkill[] = [];
	for (const { path, content } of await workspace.skillHeaders()) {
		try {
			const { name, description, disableModelInvocation } = parseSkillFile(content, paths.basename(paths.dirname(path)));
			skills.push({ name, description, disableModelInvocation, path, scope: "project", remote: true, source });
		} catch (error) {
			if (!(error instanceof SkillLoadError)) throw error;
			resources.diagnostics.push({ type: "warning", path, message: error.message });
		}
	}
	resources.setRemoteSkills(skills);
}
