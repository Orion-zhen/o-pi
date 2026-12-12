import { existsSync, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { compile, type Validator } from "@earendil-works/pi-schema";
import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";
import { ancestorDirectories } from "../resources/paths.ts";
import type { ProjectText } from "../resources/text.ts";
import { agentSchemaPath, defaultAgentConfigPath } from "../../platform/installation.ts";
import { isRecord } from "../../platform/record.ts";
import { mergeConfigValues } from "./values.ts";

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
	project: boolean;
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
	session: moduleConfig("session", true),
	model: moduleConfig("model", true),
	tools: moduleConfig("tools", true),
	resources: moduleConfig("resources", true),
	notices: moduleConfig("notices"),
	approvalGate: moduleConfig("approval-gate"),
	autoTitle: moduleConfig("auto-title"),
	shellTools: moduleConfig("shell-tools"),
	discordPresence: moduleConfig("discord-presence", true),
	fileTools: moduleConfig("file-tools", true),
	lsp: moduleConfig("lsp", true),
	subagent: moduleConfig("subagent"),
	gui: moduleConfig("gui"),
	webTools: moduleConfig("web-tools"),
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
	const schemaPath = agentSchemaPath(`${definition.label}.schema.json`);
	const complete = kind === "default";
	const key = `${schemaPath}\0${complete}`;
	let cached = validators.get(key);
	if (!cached) {
		cached = compileValidator(schemaPath, definition.label, complete);
		validators.set(key, cached);
	}
	return cached;
}

export function parseConfigOverlay(definition: ConfigDefinition, kind: OverlayKind, path: string, text: string) {
	const layer = parseLayer(definition, { kind, path }, text);
	validateConfigLayer(definition, layer);
	return layer.value;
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

export function userAgentConfigPath({ fileName }: ConfigDefinition): string {
	return path.join(getAgentDir(), "configs", fileName);
}

export function projectAgentConfigPath(cwd: string, { fileName, project }: ConfigDefinition): string | undefined {
	if (!project) return;
	const root = findNearestProjectRoot(cwd);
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

function moduleConfig(label: string, project = false): ConfigDefinition {
	return { label, fileName: `${label}.jsonc`, project };
}

function requireFixedProperties(schema: Record<string, unknown>): void {
	const properties = schema.properties;
	if (!isRecord(properties)) return;
	// SDK 接管的可选参数只校验显式覆盖，不在默认文件里复制 SDK 的值。
	schema.required = Object.keys(properties).filter(name => {
		const child = properties[name];
		return name !== "$schema" && !(isRecord(child) && child["x-sdk-default"] === true);
	});
	for (const child of Object.values(properties)) {
		if (isRecord(child) && child.type === "object" && child["x-sdk-default"] !== true) requireFixedProperties(child);
	}
}
