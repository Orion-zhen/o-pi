import { existsSync, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { compile, type Validator } from "@earendil-works/pi-schema";
import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";
import { ancestorDirectories } from "../project-resources/paths.ts";
import type { ProjectText } from "../project-resources/text.ts";
import { agentSchemaPath, defaultAgentConfigPath } from "../runtime/paths.ts";
import { isRecord, mergeConfigValues } from "./values.ts";

export class ConfigError extends Error {
	constructor(message: string, readonly details?: Record<string, unknown>) {
		super(message);
		this.name = "ConfigError";
	}
}

export type ConfigProject = string | ((definition: ConfigDefinition) => Promise<ProjectText | undefined>);

type OverlayKind = "user" | "project";
type ConfigLayerKind = "default" | OverlayKind;

export interface ConfigDefinition {
	label: string;
	fileName: string;
	userEnv: string;
	project?: { configEnv: string; rootEnv: string };
	projectSchema?: string;
}

interface LayerPath<K extends ConfigLayerKind = ConfigLayerKind> {
	kind: K;
	path: string;
}

interface ConfigLayer<K extends ConfigLayerKind = ConfigLayerKind> extends LayerPath<K> {
	value: Record<string, unknown>;
}

type LayerPaths = [LayerPath<"default">, ...LayerPath<OverlayKind>[]];
export type ConfigLayers = [ConfigLayer<"default">, ...ConfigLayer<OverlayKind>[]];

export const CONFIG_DEFINITIONS = {
	approvalGate: globalConfig("approval-gate", "PI_APPROVAL_GATE_CONFIG"),
	autoTitle: globalConfig("auto-title", "PI_AUTO_TITLE_CONFIG"),
	shellTools: globalConfig("shell-tools", "PI_SHELL_TOOLS_CONFIG"),
	discordPresence: projectConfig("discord-presence", "PI_DISCORD_PRESENCE_CONFIG", "PI_DISCORD_PRESENCE_PROJECT_CONFIG", "PI_DISCORD_PRESENCE_PROJECT_ROOT"),
	fileTools: projectConfig("file-tools", "PI_FILE_TOOLS_CONFIG", "PI_FILE_TOOLS_PROJECT_CONFIG", "PI_FILE_TOOLS_PROJECT_ROOT"),
	lsp: projectConfig("lsp", "PI_LSP_CONFIG", "PI_LSP_PROJECT_CONFIG", "PI_LSP_PROJECT_ROOT"),
	subagent: {
		...projectConfig("subagent", "PI_SUBAGENT_USER_CONFIG", "PI_SUBAGENT_PROJECT_CONFIG", "PI_SUBAGENT_PROJECT_ROOT"),
		projectSchema: "subagent-project.schema.json",
	},
	gui: globalConfig("gui", "PI_GUI_CONFIG"),
	tui: globalConfig("tui", "PI_TUI_CONFIG"),
	webTools: globalConfig("web-tools", "PI_WEB_TOOLS_CONFIG"),
};

function parseLayer<K extends ConfigLayerKind>(definition: ConfigDefinition, source: LayerPath<K>, text: string): ConfigLayer<K> {
	const errors: ParseError[] = [];
	const value: unknown = parse(text.replace(/^\uFEFF/u, ""), errors, { allowTrailingComma: true });
	const label = `${definition.label} ${source.kind} config`;
	const details = { layer: source.kind, path: source.path };
	const first = errors[0];
	if (first) throw new ConfigError(`${label} is not valid JSONC.`, {
		...details, error: printParseErrorCode(first.error), offset: first.offset,
	});
	if (!isRecord(value)) throw new ConfigError(`${label} must be an object.`, details);
	return { ...source, value };
}

function unreadableLayer({ label }: ConfigDefinition, { kind, path }: LayerPath): ConfigError {
	return new ConfigError(`${label} ${kind} config cannot be read.`, { layer: kind, path });
}

function readLayer(definition: ConfigDefinition, source: LayerPath<"default">): Promise<ConfigLayer<"default">>;
function readLayer(definition: ConfigDefinition, source: LayerPath<OverlayKind>): Promise<ConfigLayer<OverlayKind> | undefined>;
async function readLayer(definition: ConfigDefinition, source: LayerPath) {
	let text: string;
	try {
		text = await readFile(source.path, "utf8");
	} catch (error) {
		if (!isNotFound(error)) throw unreadableLayer(definition, source);
		if (source.kind !== "default") return undefined;
		throw new ConfigError(`${definition.label} default config is missing.`, { layer: source.kind, path: source.path });
	}
	return parseLayer(definition, source, text);
}

export function validateConfigLayer(definition: ConfigDefinition, layer: ConfigLayer): void {
	const { validator } = configSchema(definition, layer.kind);
	if (!validator.check(layer.value)) {
		throw new ConfigError(`${definition.label} ${layer.kind} config does not match schema.`, {
			layer: layer.kind, path: layer.path, errors: validator.errors(layer.value),
		});
	}
}

export async function loadConfigLayers(definition: ConfigDefinition, project?: ConfigProject): Promise<ConfigLayers> {
	const paths = resolveConfigLayerPaths(definition, typeof project === "string" ? project : undefined);
	const [{ layers }, file] = await Promise.all([
		loadLocalConfigSnapshot(definition, paths),
		typeof project === "function" && definition.project ? project(definition) : undefined,
	]);
	if (file) layers.push(parseLayer(definition, { kind: "project", path: file.path }, file.content));
	return layers;
}

/** 整次加载固定一组路径。只有读前和读后指纹相同时才接受快照。 */
export async function loadLocalConfigSnapshot(definition: ConfigDefinition, paths: LayerPaths, initialFingerprint?: string) {
	const [defaultSource, ...optionalSources] = paths;
	let before = initialFingerprint ?? await configLayerFingerprint(definition, paths);
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const layers: ConfigLayers = [await readLayer(definition, defaultSource)];
		for (const source of optionalSources) {
			const layer = await readLayer(definition, source);
			if (layer) layers.push(layer);
		}
		const after = await configLayerFingerprint(definition, paths);
		if (before === after) return { layers, fingerprint: after };
		before = after;
	}
	throw new ConfigError(`${definition.label} config changed while being read.`, { paths: paths.map(source => source.path) });
}

export async function loadValidatedConfigLayers(definition: ConfigDefinition, project?: ConfigProject) {
	const layers = await loadConfigLayers(definition, project);
	for (const layer of layers) validateConfigLayer(definition, layer);
	return layers;
}

export async function loadMergedConfig<T>(definition: ConfigDefinition): Promise<T> {
	return mergeConfigLayers<T>(await loadValidatedConfigLayers(definition));
}

export function mergeConfigLayers<T>([defaults, ...overrides]: ConfigLayers): T {
	let merged: unknown = defaults.value;
	for (const layer of overrides) merged = mergeConfigValues(merged, layer.value);
	return merged as T;
}

/** 只有调用方提供宿主项目目录时，才读取对应的项目覆盖层。 */
export function resolveConfigLayerPaths(definition: ConfigDefinition, projectCwd?: string): LayerPaths {
	const paths: LayerPaths = [
		{ kind: "default", path: defaultAgentConfigPath(definition.fileName) },
		{ kind: "user", path: userAgentConfigPath(definition) },
	];
	if (projectCwd === undefined) return paths;
	const projectPath = projectAgentConfigPath(projectCwd, definition);
	if (projectPath !== undefined) paths.push({ kind: "project", path: projectPath });
	return paths;
}

export async function configLayerFingerprint(definition: ConfigDefinition, paths: LayerPaths): Promise<string> {
	const parts = await Promise.all(paths.map(async source => {
		try {
			const info = await stat(source.path);
			return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
		} catch (error) {
			if (isNotFound(error)) return "missing";
			throw unreadableLayer(definition, source);
		}
	}));
	return parts.join("|");
}

interface ConfigSchema {
	schema: Record<string, unknown>;
	validator: Validator;
}

const validators = new Map<string, ConfigSchema>();

export function configSchema(definition: ConfigDefinition, kind: ConfigLayerKind = "user"): ConfigSchema {
	const projectSchema = kind === "project" ? definition.projectSchema : undefined;
	const schemaPath = agentSchemaPath(projectSchema ?? `${definition.label}.schema.json`);
	const complete = kind === "default";
	const key = `${schemaPath}\0${complete}`;
	let cached = validators.get(key);
	if (!cached) {
		cached = compileValidator(schemaPath, projectSchema ? `${definition.label} project` : definition.label, complete);
		validators.set(key, cached);
	}
	return cached;
}

export function readDefaultJsoncConfigSync<T>(definition: ConfigDefinition): T {
	const source: LayerPath<"default"> = { kind: "default", path: defaultAgentConfigPath(definition.fileName) };
	let text: string;
	try {
		text = readFileSync(source.path, "utf8");
	} catch {
		throw unreadableLayer(definition, source);
	}
	const layer = parseLayer(definition, source, text);
	validateConfigLayer(definition, layer);
	return layer.value as T;
}

function compileValidator(schemaPath: string, label: string, complete: boolean): ConfigSchema {
	let text: string;
	try {
		text = readFileSync(schemaPath, "utf8");
	} catch {
		throw new ConfigError(`${label} schema cannot be read.`, { path: schemaPath });
	}
	try {
		const schema: unknown = JSON.parse(text);
		if (!isRecord(schema)) throw new Error("Schema must be an object.");
		if (complete) requireFixedProperties(schema);
		return { schema, validator: compile(schema) };
	} catch (error) {
		throw new ConfigError(`${label} schema is invalid.`, {
			path: schemaPath, error: error instanceof Error ? error.message : String(error),
		});
	}
}

export function userAgentConfigPath({ fileName, userEnv }: ConfigDefinition): string {
	return process.env[userEnv] ?? path.join(getAgentDir(), "configs", fileName);
}

export function projectAgentConfigPath(cwd: string, { fileName, project }: ConfigDefinition): string | undefined {
	if (!project) return;
	const explicit = process.env[project.configEnv];
	if (explicit) return explicit;
	const root = process.env[project.rootEnv] ?? findNearestProjectRoot(cwd);
	return root === undefined ? undefined : path.join(root, ".pi", "configs", fileName);
}

function findNearestProjectRoot(cwd: string): string | undefined {
	for (const dir of ancestorDirectories(cwd)) {
		if (existsSync(path.join(dir, ".pi"))) return dir;
	}
}

export function isNotFound(error: unknown): boolean {
	return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function globalConfig(label: string, userEnv: string): ConfigDefinition {
	return { label, fileName: `${label}.jsonc`, userEnv };
}

function projectConfig(label: string, userEnv: string, configEnv: string, rootEnv: string): ConfigDefinition {
	return { ...globalConfig(label, userEnv), project: { configEnv, rootEnv } };
}

function requireFixedProperties(schema: Record<string, unknown>): void {
	const properties = schema.properties;
	if (!isRecord(properties)) return;
	schema.required = Object.keys(properties).filter(name => name !== "$schema");
	for (const child of Object.values(properties)) {
		if (isRecord(child) && child.type === "object") requireFixedProperties(child);
	}
}
