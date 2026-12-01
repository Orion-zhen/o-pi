import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RemoteWorkspace } from "../workspace.ts";
import { parseSkillFile, SkillFrontmatterError } from "../../skill-context/frontmatter.ts";
import type { IndexedSkill, SkillCandidate } from "../../skill-context/types.ts";

/** SDK 只能从本机 Markdown 发现斜杠命令。临时索引只含元数据，不保存正文或资源。 */
export class RemoteProjectSkills {
	get id() { return this.workspace.skillSourceId; }
	private candidates = new Map<string, IndexedSkill>();
	private indexDir?: string;

	constructor(private readonly workspace: Pick<RemoteWorkspace, "skillSourceId" | "readSkill" | "skillHeaders" | "paths">) {}

	isIndexFile(file: string): boolean {
		return path.dirname(file) === this.indexDir;
	}

	/** 暂存文件只供 SDK 注册命令。仅在项目受信任时用远端原件覆盖同名技能。 */
	select<T extends SkillCandidate>(local: readonly T[], trusted: boolean): (T | IndexedSkill)[] {
		const originals = local.filter(skill => !this.isIndexFile(skill.path));
		if (!trusted) return originals;
		return [...this.candidates.values(), ...originals.filter(skill => !this.candidates.has(skill.name))];
	}

	async discover(existingNames: Set<string>, warn: (message: string) => void): Promise<string[]> {
		await this.dispose();
		const found = new Map<string, IndexedSkill>();
		for (const { path: file, content } of await this.workspace.skillHeaders()) {
			try {
				const { name, description, disableModelInvocation } = parseSkillFile(content, this.workspace.paths.basename(this.workspace.paths.dirname(file)));
				if (!found.has(name)) found.set(name, { name, description, disableModelInvocation, path: file, scope: "project", source: this });
			} catch (error) {
				if (!(error instanceof SkillFrontmatterError)) throw error;
				warn(`${file}: ${error.message}`);
			}
		}
		const paths: string[] = [];
		try {
			for (const skill of found.values()) {
				if (existingNames.has(skill.name)) continue;
				this.indexDir ??= await mkdtemp(path.join(tmpdir(), "opi-skill-index-"));
				const file = path.join(this.indexDir, `skill-${paths.length}.md`);
				await writeFile(file, `---\nname: ${JSON.stringify(skill.name)}\ndescription: ${JSON.stringify(skill.description)}\ndisable-model-invocation: ${skill.disableModelInvocation}\n---\n`);
				paths.push(file);
			}
			this.candidates = found;
			return paths;
		} catch (error) { await this.dispose(); throw error; }
	}

	async readOriginal(file: string) {
		const root = this.workspace.paths.dirname(file);
		return { path: file, root, fallbackName: this.workspace.paths.basename(root), content: new TextDecoder().decode(await this.workspace.readSkill(file)) };
	}

	async dispose() {
		this.candidates.clear();
		if (this.indexDir) await rm(this.indexDir, { recursive: true, force: true });
		delete this.indexDir;
	}
}
