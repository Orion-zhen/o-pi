import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { homedir } from "node:os";
import { localSkill } from "../skills/frontmatter.ts";
import { parseFrontmatter } from "../../workspace/resources/frontmatter.ts";
import type { IndexedSkill } from "../skills/types.ts";
import { localSource } from "../skills/loader.ts";
import { userPromptPaths } from "../templates/discovery.ts";
import { fileSource, type SourceInfo, type ResourceDiagnostic } from "../../workspace/resources/source.ts";
import { promptTemplate, type PromptTemplate } from "../templates/template.ts";
import { getPathComparisonKey, pathsEqual } from "../../platform/storage/agent-paths.ts";
import type { ResourcePreferences } from "../../session/settings/types.ts";
import type { WorkspaceSettings } from "../../session/settings/workspace.ts";
import type { ProjectText } from "../../workspace/resources/text.ts";
import { collectAncestorDirs, safeRealpath } from "../../workspace/resources/paths.ts";
import { configuredPaths, markdownPaths } from "./markdown-paths.ts";

type Group = "skills" | "prompts";
interface ResourceScope {
	scope: "user" | "project";
	baseDir: string;
	config: Partial<ResourcePreferences>;
}

/** 只收集 Markdown。每个名称保留优先级最高的文件，不把远端会话存储目录当作项目。 */
export class WorkspaceResources {
	private readonly localSkills = new Map<string, IndexedSkill>();
	private withRemote: ReadonlyMap<string, IndexedSkill> | undefined;
	readonly prompts = new Map<string, PromptTemplate>();
	readonly diagnostics: ResourceDiagnostic[] = [];
	private seen: Record<Group, Set<string>> = { skills: new Set(), prompts: new Set() };

	private conflicts = new Map<string, { active: string; ignored: string[] }>();

	skills(trusted: boolean): ReadonlyMap<string, IndexedSkill> {
		return trusted && this.withRemote ? this.withRemote : this.localSkills;
	}

	setRemoteSkills(skills: Iterable<IndexedSkill>) {
		const index = new Map<string, IndexedSkill>();
		for (const skill of skills) this.keep("skills", index, skill);
		for (const skill of this.localSkills.values()) this.keep("skills", index, skill);
		this.withRemote = index;
	}

	private conflict(group: Group, name: string, active: string, ignored: string) {
		const label = group === "skills" ? `技能 /skill:${name}` : `模板 /${name}`;
		const previous = this.conflicts.get(label);
		this.conflicts.set(label, { active, ignored: [...(previous?.ignored ?? []), ignored] });
	}

	*conflictWarnings() {
		for (const [label, { active, ignored }] of this.conflicts) {
			yield `${label} 同名冲突\n生效　${active}\n忽略　${ignored.join("\n忽略　")}`;
		}
	}

	private keep<T extends IndexedSkill | PromptTemplate>(group: Group, map: Map<string, T>, item: T) {
		const existing = map.get(item.name);
		if (existing) this.conflict(group, item.name, fileSource(existing), fileSource(item));
		else map.set(item.name, item);
	}

	addRemoteTemplate(file: ProjectText, fileName: string) {
		this.addMarkdown("prompts", { path: file.path, scope: "project", remote: true }, fileName, file.content);
	}

	private add(group: Group, info: SourceInfo) {
		const real = safeRealpath(info.path);
		if (!real) return;
		const key = getPathComparisonKey(real);
		if (this.seen[group].has(key)) return;
		this.seen[group].add(key);

		let content: string;
		try { content = readFileSync(info.path, "utf8"); }
		catch (error) {
			this.diagnostics.push({ type: "warning", path: info.path, message: error instanceof Error ? error.message : String(error) });
			return;
		}
		this.addMarkdown(group, info, basename(info.path), content);
	}

	private addMarkdown(group: Group, info: SourceInfo, fileName: string, content: string) {
		const warn = (message: string) => this.diagnostics.push({ type: "warning", path: info.path, message });
		let parsed;
		try { parsed = parseFrontmatter(content); }
		catch (error) {
			if (group === "prompts" || fileName === "SKILL.md") warn(error instanceof Error ? error.message : String(error));
			return;
		}
		if (group === "prompts") {
			this.keep(group, this.prompts, promptTemplate(info, fileName, parsed.frontmatter, parsed.body));
			return;
		}
		const skill = localSkill(info, parsed.frontmatter, warn);
		if (skill) this.keep(group, this.localSkills, { ...skill, source: localSource });
	}

	load(cwd: string, agentDir: string, settings: WorkspaceSettings, local: boolean) {
		this.localSkills.clear();
		this.withRemote = undefined;
		this.prompts.clear();
		this.diagnostics.length = 0;
		this.conflicts.clear();
		this.seen.skills.clear();
		this.seen.prompts.clear();

		const scopes: ResourceScope[] = [];
		if (local && settings.isProjectTrusted()) {
			scopes.push({ scope: "project", baseDir: join(cwd, ".pi"), config: settings.resources.project });
		}
		scopes.push({ scope: "user", baseDir: agentDir, config: settings.resources.global });
		this.loadGroup("skills", scopes, cwd);
		this.loadGroup("prompts", scopes, cwd);
		for (const path of userPromptPaths()) this.extend("prompts", path, "user");
	}

	private loadGroup(group: Group, scopes: ResourceScope[], cwd: string) {
		const personal = join(homedir(), ".agents");
		const claimed = new Set<string>();
		function select(files: { path: string; enabled: boolean }[]) {
			const selected: string[] = [];
			for (const { path, enabled } of files) {
				if (claimed.has(path)) continue;
				claimed.add(path);
				if (enabled) selected.push(path);
			}
			return selected;
		}

		// 先确定显式路径的开关，再按项目、用户的顺序加载，保证不同文件同名时项目优先。
		const sources = scopes.map(({ scope, baseDir, config }) => {
			const entries = config[group] ?? [];
			const paths = configuredPaths(baseDir, entries);
			const explicit = select(paths.explicit(group === "skills" ? "pi-skills" : "recursive-prompts"));
			return { scope, entries, paths, explicit };
		});
		for (const { scope, entries, paths, explicit } of sources) {
			for (const path of explicit) this.add(group, { path, scope });
			const automatic = paths.auto(group, group === "skills" ? "pi-skills" : "prompts");
			for (const path of select(automatic)) this.add(group, { path, scope });
			if (group !== "skills") continue;

			const agents = scope === "user" ? [personal] : collectAncestorDirs(cwd, ".agents").filter(dir => !pathsEqual(dir, personal));
			for (const base of agents) {
				const files = configuredPaths(base, entries).auto(group, "agents-skills");
				for (const path of select(files)) this.add(group, { path, scope });
			}
		}
	}

	extend(group: Group, path: string, scope: "user" | "project") {
		for (const file of markdownPaths(path, group === "skills" ? "pi-skills" : "prompts")) {
			this.add(group, { path: file, scope });
		}
	}
}
