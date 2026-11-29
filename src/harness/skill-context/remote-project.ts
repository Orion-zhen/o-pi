import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SshWorkspace } from "../ssh/workspace.ts";
import { parseSkillFile, SkillFrontmatterError } from "./frontmatter.ts";
import type { SkillCandidate } from "./types.ts";

/** SDK 只能从本机 Markdown 发现斜杠命令。临时索引只含元数据，不保存正文或资源。 */
export class RemoteProjectSkills {
	readonly id: string;
	candidates: SkillCandidate[] = [];
	private indexDir?: string;

	constructor(private readonly workspace: Pick<SshWorkspace, "host" | "root" | "readSkill" | "skillHeaders" | "paths">) {
		this.id = `${workspace.host}:${workspace.root}`;
	}

	isIndexFile(file: string): boolean {
		return path.dirname(file) === this.indexDir;
	}

	async discover(existingNames: Set<string>, warn: (message: string) => void): Promise<string[]> {
		await this.dispose();
		const found = new Map<string, SkillCandidate>();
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
			this.candidates = [...found.values()];
			return paths;
		} catch (error) { await this.dispose(); throw error; }
	}

	async readOriginal(file: string) {
		return { path: file, root: this.workspace.paths.dirname(file), content: new TextDecoder().decode(await this.workspace.readSkill(file)) };
	}

	async dispose() {
		this.candidates = [];
		if (this.indexDir) await rm(this.indexDir, { recursive: true, force: true });
		delete this.indexDir;
	}
}
