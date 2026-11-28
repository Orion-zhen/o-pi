import { posix } from "node:path";
import type { NativeFileSystem } from "../filesystem/contracts/native.ts";
import { isNativeError } from "../filesystem/kernel/native-error.ts";
import { readProjectResourceText } from "../prompt-resources/project-text.ts";
import {
	CONFIG_DEFINITIONS,
	ConfigError,
	loadValidatedConfigLayers,
	parseConfig,
	validateConfigLayer,
} from "../config-loader.ts";
import { ConfigCache, type ConfigSnapshot } from "../config-cache.ts";
import type { FilesystemPolicy } from "../filesystem/contracts/policy.ts";
import type { BuiltinIgnoreProfile } from "../filesystem/contracts/visibility.ts";
import type { FileToolLimits } from "../file-tool-limits.ts";

export interface FileToolsConfig {
	filesystem: FilesystemPolicy;
	limits: FileToolLimits;
}

interface RawFileToolsConfig {
	blocked_path?: string[];
	ignored_path?: string[];
	limits?: Partial<FileToolLimits>;
	ignore?: {
		piignore?: boolean;
		gitignore?: boolean;
		git_tracked_files_bypass?: boolean;
		builtin_profile?: BuiltinIgnoreProfile;
	};
}

interface CompleteFileToolsConfig extends Required<RawFileToolsConfig> {
	limits: FileToolLimits;
	ignore: Required<NonNullable<RawFileToolsConfig["ignore"]>>;
}

type FileToolsConfigResult =
	| { readonly ok: true; readonly value: FileToolsConfig }
	| { readonly ok: false; readonly error: ConfigError };

/** 拥有一个文件工具运行时的配置元数据缓存。 */
export class FileToolsConfigProvider {
	private readonly cache = new ConfigCache(CONFIG_DEFINITIONS.fileTools, loadMergedConfig);

	constructor(private readonly scope: "project" | "user" | NativeFileSystem = "project") {}

	async load(cwd: string, trustedRemote = false): Promise<FileToolsConfigResult> {
		try {
			const config = await this.cache.load(this.scope === "project" ? cwd : undefined);
			if (typeof this.scope !== "string" && trustedRemote) {
				const project = await remoteProjectConfig(this.scope, cwd);
				if (project) {
					config.blocked_path = appendUnique(config.blocked_path, project.blocked_path);
					config.ignored_path = appendUnique(config.ignored_path, project.ignored_path);
				}
			}
			return { ok: true, value: materializeConfig(config) };
		} catch (error) {
			if (!(error instanceof ConfigError)) throw error;
			return { ok: false, error };
		}
	}

	dispose(): void {
		this.cache.clear();
	}
}

async function remoteProjectConfig(fs: NativeFileSystem, cwd: string): Promise<RawFileToolsConfig | undefined> {
	for (let dir = cwd; ; dir = posix.dirname(dir)) {
		try {
			await fs.stat(posix.join(dir, ".pi"));
		} catch (error) {
			if (!isNativeError(error, "not-found")) throw error;
			if (dir === "/") return;
			continue;
		}
		const path = posix.join(dir, ".pi/configs/file-tools.jsonc");
		try {
			const text = await readProjectResourceText(fs, await fs.realpath(path));
			const value = parseConfig(text, "file-tools project", path, "project");
			validateConfigLayer(CONFIG_DEFINITIONS.fileTools, { kind: "project", path, value });
			return value as RawFileToolsConfig;
		} catch (error) {
			if (!isNativeError(error, "not-found")) throw error;
			return;
		}
	}
}

async function loadMergedConfig(projectCwd?: string): Promise<ConfigSnapshot<CompleteFileToolsConfig>> {
	const { layers: [defaultLayer, ...overlayLayers], fingerprint } = await loadValidatedConfigLayers(CONFIG_DEFINITIONS.fileTools, projectCwd);
	let merged = defaultLayer.value as CompleteFileToolsConfig;
	for (const layer of overlayLayers) {
		const raw = layer.value as RawFileToolsConfig;
		const project = layer.kind === "project";
		if (project) validateProjectIgnore(raw, layer.path);
		merged = {
			blocked_path: project ? appendUnique(merged.blocked_path, raw.blocked_path) : raw.blocked_path ?? merged.blocked_path,
			ignored_path: project ? appendUnique(merged.ignored_path, raw.ignored_path) : raw.ignored_path ?? merged.ignored_path,
			limits: { ...merged.limits, ...raw.limits },
			ignore: { ...merged.ignore, ...raw.ignore },
		};
	}
	return { fingerprint, value: merged };
}

function materializeConfig(raw: CompleteFileToolsConfig): FileToolsConfig {
	return {
		filesystem: {
			blockedPaths: raw.blocked_path,
			visibility: {
				ignoredPaths: raw.ignored_path,
				ignore: {
					piignore: { enabled: raw.ignore.piignore },
					gitignore: { enabled: raw.ignore.gitignore, trackedFilesBypass: raw.ignore.git_tracked_files_bypass },
					builtinProfile: raw.ignore.builtin_profile,
				},
			},
		},
		limits: raw.limits,
	};
}

function validateProjectIgnore(raw: RawFileToolsConfig, sourcePath: string): void {
	const unsupported = ["piignore", "gitignore", "git_tracked_files_bypass"].filter((key) => key in (raw.ignore ?? {}));
	if (unsupported.length > 0) {
		throw new ConfigError("project file-tools config cannot change user ignore safety switches.", {
			path: sourcePath,
			fields: unsupported.map((key) => `ignore.${key}`),
		});
	}
}

function appendUnique(base: readonly string[], extra: readonly string[] | undefined): string[] {
	return extra === undefined ? [...base] : [...new Set([...base, ...extra])];
}
