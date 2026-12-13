import type { ConfigProject } from "../config/loader.ts";
import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findPowerShell, getShellConfig } from "../platform/process/shell-config.ts";

/** 工作目录、路径语义和环境均属于执行端。项目配置来源在会话入口绑定。 */
export interface WorkspaceSite {
	platform: NodeJS.Platform;
	paths: typeof path;
	homeDirectory: string;
	temporaryDirectory: string;
	bash: boolean;
	hasPowerShell: boolean;
	label?: string;
	cwd(ctx: { cwd: string }): string;
	configProject(ctx: { cwd: string }): ConfigProject | undefined;
	realpathExisting(path: string, signal?: AbortSignal): Promise<string>;
	readEnvironment(names: readonly string[], signal?: AbortSignal): Promise<NodeJS.ProcessEnv>;
}

const sessionCwd = (ctx: { cwd: string }) => ctx.cwd;
export const hostSite: WorkspaceSite = {
	get platform() { return process.platform; }, paths: path,
	get homeDirectory() { return os.homedir(); }, get temporaryDirectory() { return os.tmpdir(); },
	get bash() { return /(?:^|[/\\])bash(?:\.exe)?$/iu.test(getShellConfig().shell); },
	get hasPowerShell() { return !!findPowerShell(); },
	cwd: sessionCwd, configProject: sessionCwd, realpathExisting: file => realpath(file),
	async readEnvironment() { return process.env; },
};
