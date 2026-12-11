import { join } from "node:path";
import { homedir } from "node:os";
import { loadSkillFromFile } from "../skill-context/local-skills.ts";
import type { Skill } from "../system-prompt/options.ts";
import { loadTemplateFromFile, type PromptTemplate } from "../prompt-resources/template.ts";
import { getPathComparisonKey, pathsEqual } from "../session/paths.ts";
import type { WorkspaceSettings } from "../runtime/settings.ts";
import { collectAncestorDirs, safeRealpath } from "./paths.ts";
import { configuredPaths, markdownPaths } from "./markdown-paths.ts";

export type SourceInfo = Skill["sourceInfo"];
export interface ResourceDiagnostic { type: "warning"; path: string; message: string }
type Group = "skills" | "prompts";

/** 只收集 Markdown。每个名称保留优先级最高的文件，不把远端会话存储目录当作项目。 */
export class WorkspaceResources {
	readonly skills = new Map<string, Skill>();
	readonly prompts = new Map<string, PromptTemplate>();
	readonly diagnostics: ResourceDiagnostic[] = [];
	private seen: Record<Group, Set<string>> = { skills: new Set(), prompts: new Set() };

	private keep<T extends { name: string; filePath: string }>(map: Map<string, T>, item: T | null) {
		if (!item) return;
		const existing = map.get(item.name);
		if (existing) this.diagnostics.push({ type: "warning", path: item.filePath, message: `name "${item.name}" collision: ${existing.filePath}` });
		else map.set(item.name, item);
	}

	private add(group: Group, info: SourceInfo) {
		const real = safeRealpath(info.path);
		if (!real) return;
		const key = getPathComparisonKey(real);
		if (this.seen[group].has(key)) return;
		this.seen[group].add(key);
		if (group === "skills") {
			const { skill, diagnostics } = loadSkillFromFile(info.path, info);
			this.diagnostics.push(...diagnostics); this.keep(this.skills, skill);
		} else {
			const { template, diagnostics } = loadTemplateFromFile(info.path, info);
			this.diagnostics.push(...diagnostics); this.keep(this.prompts, template);
		}
	}

	load(cwd: string, agentDir: string, settings: WorkspaceSettings, local: boolean, groups: readonly Group[] = ["skills", "prompts"]) {
		this.skills.clear(); this.prompts.clear(); this.diagnostics.length = 0;
		this.seen.skills.clear(); this.seen.prompts.clear();
		const personal = join(homedir(), ".agents");
		const scopes: { scope: "user" | "project"; baseDir: string; config: ReturnType<WorkspaceSettings["getSettings"]> }[] = [];
		if (local && settings.isProjectTrusted()) scopes.push({ scope: "project", baseDir: join(cwd, ".pi"), config: settings.getProjectSettings() });
		scopes.push({ scope: "user", baseDir: agentDir, config: settings.getGlobalSettings() });
		for (const group of groups) {
			const candidates = new Map<string, { enabled: boolean; info: SourceInfo; rank: number }>();
			const collect = (paths: { path: string; enabled: boolean }[], meta: Omit<SourceInfo, "path">, rank: number) => {
				for (const { path, enabled } of paths) if (!candidates.has(path)) candidates.set(path, { enabled, info: { path, ...meta }, rank });
			};
			const skills = group === "skills";
			// 显式路径的开关先于自动发现。同名但不同路径的文件仍是项目优先。
			for (const auto of [false, true]) for (const { scope, baseDir, config } of scopes) {
				const entries = config[group] ?? [];
				const paths = configuredPaths(baseDir, entries, skills ? "pi-skills" : "recursive-prompts");
				const rank = (scope === "user" ? 2 : 0) + Number(auto);
				if (!auto) { collect(paths.explicit(), { source: "local", scope, origin: "top-level" }, rank); continue; }
				const metadata = { source: "auto", scope, origin: "top-level", baseDir } as const;
				collect(paths.auto(join(baseDir, group), skills ? "pi-skills" : "prompts"), metadata, rank);
				if (!skills) continue;
				const agents = scope === "user" ? [personal] : collectAncestorDirs(cwd, ".agents").filter(dir => !pathsEqual(dir, personal));
				for (const base of agents) collect(configuredPaths(base, entries, "pi-skills").auto(join(base, group), "agents-skills"), { ...metadata, baseDir: base }, rank);
			}
			for (const { info, enabled } of [...candidates.values()].sort((a, b) => a.rank - b.rank)) {
				if (enabled) this.add(group, info);
			}
		}
	}

	extend(group: Group, path: string, source: string) {
		for (const file of markdownPaths(path, group === "skills" ? "pi-skills" : "prompts")) {
			this.add(group, { path: file, source, scope: "temporary", origin: "top-level" });
		}
	}
}
