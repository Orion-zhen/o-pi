import { fail, type ToolOutcome } from "./shared/result.ts";
import {
	CONFIG_DEFINITIONS,
	ConfigError,
	type ConfigLayers,
	type ConfigProject,
} from "../../workspace/config/loader.ts";
import { ConfigCache } from "../../workspace/config/cache.ts";
import type { FilesystemPolicy } from "../../workspace/filesystem/contracts/policy.ts";
import type { BuiltinIgnoreProfile } from "../../workspace/filesystem/contracts/visibility.ts";
import type { FileToolLimits } from "./limits.ts";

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

type CompleteFileToolsConfig = Required<RawFileToolsConfig> & {
	limits: FileToolLimits;
	ignore: Required<NonNullable<RawFileToolsConfig["ignore"]>>;
};

function configFailure(error: unknown) {
	if (!(error instanceof ConfigError)) throw error;
	return fail("CONFIG_ERROR", error.message, error.details && { details: error.details });
}

/** 拥有一个文件工具运行时的配置元数据缓存。 */
export class FileToolsConfigProvider {
	private readonly cache = new ConfigCache(CONFIG_DEFINITIONS.fileTools, mergeFileConfig);

	async load(projectCwd?: ConfigProject): Promise<ToolOutcome<FileToolsConfig>> {
		try {
			return await this.cache.load(projectCwd);
		} catch (error) {
			return configFailure(error);
		}
	}

	dispose(): void {
		this.cache.clear();
	}
}

function mergeFileConfig([defaultLayer, ...overlayLayers]: ConfigLayers): FileToolsConfig {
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
	return {
		filesystem: {
			blockedPaths: merged.blocked_path,
			visibility: {
				ignoredPaths: merged.ignored_path,
				ignore: {
					piignore: { enabled: merged.ignore.piignore },
					gitignore: { enabled: merged.ignore.gitignore, trackedFilesBypass: merged.ignore.git_tracked_files_bypass },
					builtinProfile: merged.ignore.builtin_profile,
				},
			},
		},
		limits: merged.limits,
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
