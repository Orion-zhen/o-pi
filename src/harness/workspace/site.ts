import type { ConfigProject } from "../config/loader.ts";
import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findPowerShell } from "../platform/process/shell-config.ts";
import { isFullyQualifiedPath } from "../platform/storage/paths.ts";
import { safeRealpath } from "./resources/paths.ts";

/** 工作目录、路径语义和环境均属于执行端。项目配置来源在会话入口绑定。 */
export interface WorkspaceSite {
	platform: NodeJS.Platform;
	paths: typeof path;
	homeDirectory: string;
	temporaryDirectory: string;
	canonicalTemporaryDirectory?: string | undefined;
	hasPowerShell: boolean;
	label?: string;
	cwd(ctx: { cwd: string }): string;
	configProject(ctx: { cwd: string }): ConfigProject;
	realpathExisting(path: string, signal?: AbortSignal): Promise<string>;
	readEnvironment(names: readonly string[], signal?: AbortSignal): Promise<NodeJS.ProcessEnv>;
}

const sessionCwd = (ctx: { cwd: string }) => ctx.cwd;
export const hostSite: WorkspaceSite = {
	get platform() { return process.platform; }, paths: path,
	get homeDirectory() { return os.homedir(); }, get temporaryDirectory() { return os.tmpdir(); },
	get canonicalTemporaryDirectory() {
		const dir = this.temporaryDirectory;
		if (!isFullyQualifiedPath(dir, path)) return;
		const real = safeRealpath(dir);
		return real === dir ? undefined : real;
	},
	get hasPowerShell() { return !!findPowerShell(); },
	cwd: sessionCwd, configProject: sessionCwd, realpathExisting: file => realpath(file),
	async readEnvironment() { return process.env; },
};
