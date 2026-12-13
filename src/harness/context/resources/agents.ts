import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { isNativeError } from "../../workspace/filesystem/kernel/native-error.ts";
import { parseAgentDocument, type AgentFile, type AgentProfile } from "./agent-profile.ts";

export interface AgentDefinition extends AgentProfile {
	filePath: string;
	source: AgentFile["source"];
}

export function agentsDirectory(source: AgentFile["source"]) {
	return source === "pi" ? join(getAgentDir(), "agents") : join(homedir(), ".agents", "agents");
}

async function readDirectory(source: AgentFile["source"]) {
	const dir = agentsDirectory(source);
	const warnings: string[] = [];
	const files: AgentFile[] = [];
	let entries;
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch (error) {
		if (!isAgentPathError(error)) throw error;
		if (!isNativeError(error, "not-found")) warnings.push(`Cannot read agents directory: ${dir}: ${errorMessage(error)}`);
		return { files, warnings };
	}

	for (const entry of entries) {
		const file = entry.name;
		if (!file.endsWith(".md") || !(entry.isFile() || entry.isSymbolicLink())) continue;
		const filePath = join(dir, file);
		try { files.push({ source, file, content: await readFile(filePath, "utf8"), link: entry.isSymbolicLink() }); }
		catch (error) {
			if (!isAgentPathError(error)) throw error;
			warnings.push(`${filePath}: ${errorMessage(error)}`);
		}
	}
	files.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
	return { files, warnings };
}

export async function readAgentFiles() {
	const [pi, shared] = await Promise.all([readDirectory("pi"), readDirectory("agents")]);
	return { files: [...pi.files, ...shared.files], warnings: [...pi.warnings, ...shared.warnings] };
}

export async function discoverAgents() {
	const { files, warnings } = await readAgentFiles();
	// Pi 优先，同一目录内按文件名决定优先级。
	const byName = new Map<string, AgentDefinition>();
	for (const { source, file, content } of files) {
		const filePath = join(agentsDirectory(source), file);
		let agent: AgentProfile;
		try { agent = parseAgentDocument(content, message => warnings.push(`${filePath}: ${message}`)).fields; }
		catch (error) { warnings.push(`${filePath}: ${errorMessage(error)}`); continue; }
		const existing = byName.get(agent.name);
		if (!existing) byName.set(agent.name, { ...agent, source, filePath });
		else if (existing.source === source) warnings.push(`Duplicate agent ignored: ${agent.name} (${filePath})`);
	}
	return { agents: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)), warnings };
}

function isAgentPathError(error: unknown): boolean {
	const codes = ["not-found", "not-directory", "is-directory", "access-denied", "invalid-path", "changed"] as const;
	return codes.some(code => isNativeError(error, code));
}

function errorMessage(error: unknown): string {
	if (!(error instanceof Error)) throw error;
	return error.message;
}
