import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { withConfigFileLock } from "../../config/file.ts";
import { safeRealpath } from "../resources/paths.ts";
import { pathsEqual, resolvePath } from "../../platform/storage/agent-paths.ts";

type ProjectTrustDecision = boolean | null;

export interface ProjectTrustUpdate {
	path: string;
	decision: ProjectTrustDecision;
}

type TrustFile = Record<string, ProjectTrustDecision>;

const TRUST_REQUIRING_PROJECT_CONFIG_RESOURCES = [
	"configs/session.jsonc", "configs/resources.jsonc", "configs/model.jsonc", "configs/tools.jsonc",
	"mcp.json",
	"skills",
	"prompts",
	"themes",
	"SYSTEM.md",
	"APPEND_SYSTEM.md",
] as const;

function normalizeCwd(cwd: string): string {
	const resolved = resolvePath(cwd);
	return safeRealpath(resolved) ?? resolved;
}

function findTrustFileKeys(data: TrustFile, path: string): string[] {
	return Object.keys(data).filter((key) => pathsEqual(key, path));
}

function findNearestDecision(data: TrustFile, cwd: string): ProjectTrustDecision {
	let currentDir = normalizeCwd(cwd);
	while (true) {
		for (const key of findTrustFileKeys(data, currentDir)) {
			const value = data[key];
			if (value !== null && value !== undefined) return value;
		}

		const parentDir = dirname(currentDir);
		if (parentDir === currentDir) {
			return null;
		}
		currentDir = parentDir;
	}
}

function readTrustFile(path: string): TrustFile {
	if (!existsSync(path)) {
		return {};
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf-8").replace(/^\uFEFF/, ""));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`Failed to read trust store ${path}: ${message}`);
	}

	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`Invalid trust store ${path}: expected an object`);
	}

	const data: TrustFile = {};
	for (const [key, value] of Object.entries(parsed)) {
		if (value !== true && value !== false && value !== null) {
			throw new Error(`Invalid trust store ${path}: value for ${JSON.stringify(key)} must be true, false, or null`);
		}
		data[key] = value;
	}
	return data;
}

function writeTrustFile(path: string, data: TrustFile): void {
	const sorted = Object.fromEntries(Object.keys(data).sort().map(key => [key, data[key]]));
	writeFileSync(path, `${JSON.stringify(sorted, null, 2)}\n`, "utf-8");
}

export function hasTrustRequiringProjectResources(cwd: string): boolean {
	const homeDir = normalizeCwd(process.env.HOME || homedir());
	const userAgentsSkillsDir = join(homeDir, ".agents", "skills");
	let inResourceScope = true;
	let currentDir = normalizeCwd(cwd);

	const configDir = join(currentDir, ".pi");
	if (TRUST_REQUIRING_PROJECT_CONFIG_RESOURCES.some((entry) => existsSync(join(configDir, entry)))) {
		return true;
	}

	while (true) {
		const agentsSkillsDir = join(currentDir, ".agents", "skills");
		if (!pathsEqual(agentsSkillsDir, userAgentsSkillsDir) && existsSync(agentsSkillsDir)) {
			return true;
		}

		if (inResourceScope && (existsSync(join(currentDir, ".pi", "skills")) ||
			(!pathsEqual(currentDir, homeDir) && existsSync(join(currentDir, ".agents", "prompts"))))) return true;
		if (existsSync(join(currentDir, ".git"))) inResourceScope = false;
		const parentDir = dirname(currentDir);
		if (parentDir === currentDir) {
			return false;
		}
		currentDir = parentDir;
	}
}

export class ProjectTrustStore {
	private trustPath: string;

	constructor(agentDir: string) {
		this.trustPath = join(resolvePath(agentDir), "trust.json");
	}

	get(cwd: string): ProjectTrustDecision {
		return withConfigFileLock(this.trustPath, 0o777, () => findNearestDecision(readTrustFile(this.trustPath), cwd));
	}

	setMany(decisions: ProjectTrustUpdate[]): void {
		withConfigFileLock(this.trustPath, 0o777, () => {
			const data = readTrustFile(this.trustPath);
			for (const { path, decision } of decisions) {
				const key = normalizeCwd(path);
				for (const existingKey of findTrustFileKeys(data, key)) {
					delete data[existingKey];
				}
				if (decision !== null) {
					data[key] = decision;
				}
			}
			writeTrustFile(this.trustPath, data);
		});
	}
}
