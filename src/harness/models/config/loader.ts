import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { isNotFound } from "../../workspace/config/loader.ts";
import { modelsConfigSchema, type ModelsConfig, type ProviderConfig } from "./schema.ts";
import { parseModelsDocument, type ConfigObject } from "./document.ts";
import { createModelsValidator } from "./validation.ts";

const validate = createModelsValidator(modelsConfigSchema);

export function validateProviderConfig(id: string, provider: ConfigObject): ProviderConfig {
	validate({ providers: { [id]: provider } });
	return provider;
}

function invalidModelsConfig(path: string, reason: string): Error {
	return new Error(`Invalid ${path}:\n${reason}`);
}

export function defaultModelsPath(): string {
	return path.join(getAgentDir(), "models.json");
}

/** 沿用 SDK 原生 schema，并校验扩展字段。 */
export async function loadModelsConfig(configPath: string): Promise<ModelsConfig | undefined> {
	let text: string;
	try {
		text = await readFile(configPath, "utf8");
	} catch (error) {
		if (isNotFound(error)) return undefined;
		throw invalidModelsConfig(configPath, "file cannot be read");
	}
	return parseModelsConfig(text, configPath);
}

export function parseModelsConfig(text: string, configPath: string): ModelsConfig {
	try { return validate(parseModelsDocument(text)); }
	catch (error) { throw invalidModelsConfig(configPath, error instanceof Error ? error.message : String(error)); }
}

export async function ensure_private_config_permissions(configPath: string): Promise<string | undefined> {
	if (process.platform === "win32") return undefined;
	let info;
	try {
		info = await stat(configPath);
	} catch (error) {
		if (isNotFound(error)) return undefined;
		throw error;
	}
	if ((info.mode & 0o077) === 0) return undefined;
	return `Warning: ${configPath} may contain API keys and is readable or writable by group/others. Run: chmod 600 ${configPath}`;
}
