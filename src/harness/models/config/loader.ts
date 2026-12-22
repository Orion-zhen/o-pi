import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { isNotFound } from "../../config/loader.ts";
import { modelsConfigSchema, type ModelsConfig, type ProviderConfig } from "./schema.ts";
import { parseModelsSource } from "./document.ts";
import { createModelsValidator, formatIssues } from "./validation.ts";

const check = createModelsValidator(modelsConfigSchema);

function validate(source: Parameters<typeof check>[0]) {
	const { value, issues } = check(source);
	if (!value) throw new Error(formatIssues(issues));
	return value;
}

export function validateProviderConfig(id: string, provider: unknown): ProviderConfig {
	validate({ providers: { [id]: provider } });
	return provider as ProviderConfig;
}

function invalidModelsConfig(path: string, reason: string): Error {
	return new Error(`Invalid ${path}:\n${reason}`);
}

export function defaultModelsPath(agentDir = getAgentDir()): string {
	return path.join(agentDir, "models.json");
}

/** 沿用 SDK 原生 schema，并校验扩展字段。 */
export async function loadModelsConfig(configPath: string, onInvalidProvider: (reason: string) => void): Promise<ModelsConfig | undefined> {
	let text: string;
	try {
		if (process.platform !== "win32" && ((await stat(configPath)).mode & 0o077) !== 0) {
			console.warn(`Warning: ${configPath} may contain API keys and is readable or writable by group/others. Run: chmod 600 ${configPath}`);
		}
		text = await readFile(configPath, "utf8");
	} catch (error) {
		if (isNotFound(error)) return undefined;
		throw invalidModelsConfig(configPath, "file cannot be read");
	}
	return parseModelsConfig(text, configPath, onInvalidProvider);
}

export function parseModelsConfig(text: string, configPath: string, onInvalidProvider?: (reason: string) => void): ModelsConfig {
	try {
		const source = parseModelsSource(text);
		if (!onInvalidProvider) return validate(source);
		const config = validate({ ...source, providers: {} });
		for (const [id, provider] of Object.entries(source.providers)) {
			try { config.providers[id] = validateProviderConfig(id, provider); }
			catch (error) { onInvalidProvider(String(error)); }
		}
		return config;
	} catch (error) { throw invalidModelsConfig(configPath, error instanceof Error ? error.message : String(error)); }
}
