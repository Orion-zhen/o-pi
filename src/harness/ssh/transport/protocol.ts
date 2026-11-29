import type { ShellLimits } from "../../shell-runtime/config.ts";
import type { ShellSessionMetadata } from "../../shell-runtime/environment.ts";
import type { LspTransport } from "../../lsp/types.ts";
import type { NativeMetadata } from "../../filesystem/contracts/native.ts";

export type FileRequest =
	| [op: "stat" | "lstat" | "realpath" | "readlink" | "list" | "mkdir", path: string]
	| [op: "read", path: string, version: string, offset: number, length: number]
	| [op: "preview-version", root: string, name: string]
	| [op: "preview-read", root: string, name: string, version: string, offset: number, length: number];

export interface WorkspaceInfo {
	readonly platform: NodeJS.Platform;
	readonly homeDirectory: string;
	readonly root: string;
	readonly temporaryDirectory: string;
}

export interface RemoteShellSettings {
	readonly inherit: boolean;
	readonly removeNames: string[];
	readonly session: Omit<ShellSessionMetadata, "sessionFile">;
}

/** 审批时确定虚拟环境；执行时沿用同一辅助进程的环境和过滤设置。 */
export interface RemoteShellEnvironment extends RemoteShellSettings {
	readonly virtualEnv?: string;
}

export interface ModelShellRequest {
	command: string;
	cwd: string;
	timeout: number;
	limits: ShellLimits;
	environment: RemoteShellEnvironment;
	live: boolean;
}

export type Request =
	| FileRequest
	| [op: "write", path: string, mode: number | null]
	| [op: "seal", transaction: number]
	| [op: "finish-write", transaction: number, commit: boolean]
	| [op: "model-shell", call: ModelShellRequest]
	| [op: "worktree-git", cwd: string, args: string[]]
	| [op: "which", cwd: string, command: string]
	| [op: "workspace", path: string]
	| [op: "project-instructions" | "skill-headers" | "trust-resources", root: string]
	| [op: "lsp", transport: LspTransport, cwd: string]
	| [op: "feed", stream: number, bytes: string | null]
	| [op: "environment", names: readonly string[]]
	| [op: "bash-environment", names: readonly string[], cwd: string, venvPaths: string[], settings: RemoteShellSettings]
	| [op: "exec", program: "git" | "bash", args: string[], cwd: string];
export type RequestFrame = [id: number, ...request: Request | [op: "cancel"] | [op: "chunk", base64: string]];
export type Value = boolean | string | number | NativeMetadata | WorkspaceInfo | null;
export type ResponseFrame = [id: number, op: "update"] | [id: number, op: "ok", value: Value] | [id: number, op: "data", base64: string] | [id: number, op: "error", code: string | null, message: string];
