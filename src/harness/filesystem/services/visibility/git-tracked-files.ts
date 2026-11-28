import { execFile } from "node:child_process";
import type path from "node:path";
import { promisify } from "node:util";

import { NativeFileSystemError, type NativeFileSystem } from "../../contracts/native.ts";
import { SharedBuild } from "./shared-build.ts";

const execFileAsync = promisify(execFile);
export type RunGit = (args: string[], signal?: AbortSignal) => Promise<Buffer>;
const localGit: RunGit = async (args, signal) => (await execFileAsync("git", args, { encoding: "buffer", maxBuffer: 20 * 1024 * 1024, ...(signal && { signal }) })).stdout;

export interface GitTrackedFiles {
	paths: ReadonlySet<string>;
	ignoreCase: boolean | undefined;
}

interface GitCacheEntry {
	marker: string;
	statePaths: string[];
	stateFingerprint: string;
	result: GitTrackedFiles;
}

/** Visibility-owned Git index loader. Git and metadata failures intentionally fail open. */
export class GitTrackedFilesLoader {
	private readonly cache = new Map<string, GitCacheEntry>();
	private readonly pending = new Map<string, SharedBuild<GitCacheEntry>>();
	private epoch = 0;

	constructor(private readonly native: NativeFileSystem, private readonly paths: typeof path.posix, private readonly git: RunGit = localGit) {}

	async load(workspaceRoot: string, signal?: AbortSignal): Promise<GitTrackedFiles> {
		const marker = await this.fileFingerprint(this.paths.join(workspaceRoot, ".git"), signal);
		const cached = this.cache.get(workspaceRoot);
		if (cached?.marker === marker) {
			const stateFingerprint = await this.filesFingerprint(cached.statePaths, signal);
			if (stateFingerprint === cached.stateFingerprint) return cached.result;
		}

		let pending = this.pending.get(workspaceRoot);
		if (pending === undefined) {
			const epoch = this.epoch;
			const created = new SharedBuild(
				async (ownerSignal) => {
					const entry = await this.refreshGitState(workspaceRoot, marker, ownerSignal);
					if (this.epoch === epoch) this.cache.set(workspaceRoot, entry);
					return entry;
				},
				{
					createConsumerAbort: () => new NativeFileSystemError("aborted", "git", workspaceRoot),
					onSettled: () => {
						if (this.pending.get(workspaceRoot) === created) this.pending.delete(workspaceRoot);
					},
				},
			);
			this.pending.set(workspaceRoot, created);
			pending = created;
		}
		return (await pending.consume(signal)).result;
	}

	clear(): void {
		this.epoch += 1;
		this.cache.clear();
		for (const pending of this.pending.values()) pending.abort();
		this.pending.clear();
	}

	private async refreshGitState(workspaceRoot: string, marker: string, signal?: AbortSignal): Promise<GitCacheEntry> {
		const statePaths = await resolveGitStatePaths(this.git, workspaceRoot, signal);
		const [paths, ignoreCase, stateFingerprint] = await Promise.allSettled([
			readTrackedPaths(this.git, workspaceRoot, signal),
			readIgnoreCase(this.git, workspaceRoot, signal),
			this.filesFingerprint(statePaths, signal),
		]);
		if (paths.status === "rejected") throw paths.reason;
		if (ignoreCase.status === "rejected") throw ignoreCase.reason;
		if (stateFingerprint.status === "rejected") throw stateFingerprint.reason;
		return {
			marker,
			statePaths,
			stateFingerprint: stateFingerprint.value,
			result: { paths: paths.value, ignoreCase: ignoreCase.value },
		};
	}

	private async filesFingerprint(paths: readonly string[], signal?: AbortSignal): Promise<string> {
		return (await Promise.all(paths.map(async (filePath) => await this.fileFingerprint(filePath, signal)))).join("|");
	}

	private async fileFingerprint(filePath: string, signal?: AbortSignal): Promise<string> {
		try {
			const info = await this.native.lstat(filePath, signal === undefined ? {} : { signal });
			return `${filePath}:${info.version}`;
		} catch (error) {
			if (error instanceof NativeFileSystemError && error.code === "aborted") throw error;
			return `${filePath}:missing`;
		}
	}
}

async function resolveGitStatePaths(git: RunGit, workspaceRoot: string, signal?: AbortSignal): Promise<string[]> {
	try {
		const stdout = (await git(["--no-optional-locks", "-C", workspaceRoot, "rev-parse", "--path-format=absolute", "--git-path", "index", "--git-path", "config"], signal)).toString();
		return stdout.split(/\r?\n/u).filter((value) => value.length > 0);
	} catch (error) {
		throwIfAborted(error, signal, workspaceRoot);
		return [];
	}
}

async function readTrackedPaths(git: RunGit, workspaceRoot: string, signal?: AbortSignal): Promise<ReadonlySet<string>> {
	try {
		const stdout = await git(["--no-optional-locks", "-C", workspaceRoot, "ls-files", "-z"], signal);
		return new Set(stdout.toString("utf8").split("\0").filter((entry) => entry !== ""));
	} catch (error) {
		throwIfAborted(error, signal, workspaceRoot);
		return new Set();
	}
}

async function readIgnoreCase(git: RunGit, workspaceRoot: string, signal?: AbortSignal): Promise<boolean | undefined> {
	try {
		const stdout = (await git(["--no-optional-locks", "-C", workspaceRoot, "config", "--get", "core.ignoreCase"], signal)).toString();
		const value = stdout.trim().toLowerCase();
		if (value === "true") return true;
		if (value === "false") return false;
		return undefined;
	} catch (error) {
		throwIfAborted(error, signal, workspaceRoot);
		return undefined;
	}
}

function throwIfAborted(error: unknown, signal: AbortSignal | undefined, workspaceRoot: string): void {
	if (signal?.aborted === true || (error instanceof Error && error.name === "AbortError")) {
		throw new NativeFileSystemError("aborted", "git", workspaceRoot, { cause: error });
	}
}
