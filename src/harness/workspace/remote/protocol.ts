import type { JsonRpcMessage } from "@earendil-works/pi-mcp";
import type { FileToolsConfig } from "../../tools/files/config.ts";
import type { FileCall } from "../../tools/files/workspace/calls.ts";
import type { ObservationEntry } from "../../tools/files/runtime/observation-store.ts";
import type { FilesystemPathAccess } from "../filesystem/contracts/access.ts";
import type { LspQuery } from "../lsp/report.ts";
import type { LspConfigResult } from "../lsp/types.ts";
import type { ShellName } from "../../tools/shell/runtime/platform.ts";
import type { ShellLimits } from "../../tools/shell/runtime/config.ts";
import type { ShellSessionMetadata } from "../../tools/shell/runtime/environment.ts";
import type { PromptFileSelection } from "../../context/system-prompt/project-context.ts";
import type { GitRevision } from "../../observability/telemetry/types.ts";

export interface PreviewFileStat {
	sizeBytes: number;
	version: string;
}

export interface FileContext {
	sessionId: string;
	config: FileToolsConfig;
}

export type FileServiceRequest = ["open", config: LspConfigResult] | ["close"] | FileOperation;
export type FileOperation = FileJsonOperation | FileControlOperation;
export type FileJsonOperation =
	| ["call", call: FileCall, context: FileContext, access: FilesystemPathAccess, mutation: { id: string; live: boolean } | null]
	| ["observations", sessionId: string]
	| ["lsp-report", query: LspQuery];
export type FileControlOperation =
	| ["begin-mutation", id: string, context: FileContext]
	| ["end-mutation", id: string, finished: boolean]
	| ["restore", sessionId: string, entries: readonly ObservationEntry[]]
	| ["lsp-reload", config: LspConfigResult]
	| ["batch", ids: string[]] | ["started" | "ended", id: string];

export interface WorkspaceInfo {
	readonly platform: NodeJS.Platform;
	readonly homeDirectory: string;
	readonly root: string;
	readonly temporaryDirectory: string;
	readonly hasPowerShell: boolean;
}

export interface RemoteShellSettings {
	readonly inherit: boolean;
	readonly removeNames: string[];
	readonly session: Omit<ShellSessionMetadata, "sessionFile">;
}

/** 审批时确定虚拟环境，执行时沿用同一 worker 的环境和过滤设置。 */
export interface RemoteShellEnvironment extends RemoteShellSettings {
	readonly virtualEnv?: string;
}

export interface ModelShellRequest {
	shell: ShellName;
	command: string;
	cwd: string;
	timeout: number;
	limits: ShellLimits;
	environment: RemoteShellEnvironment;
	live: boolean;
}

export type ProjectResourceRequest =
	| [op: "project-prompt", inputs: PromptFileSelection]
	| [op: "skill-headers"]
	| [op: "prompt-templates", windowsHost: boolean];

export type RecordRequest = [op: "list", path: string] | ProjectResourceRequest;

export type Request =
	| [op: "realpath", path: string]
	| [op: "preview-stat", name: string]
	| [op: "preview-read", name: string, version: string, offset: number, length: number]
	| [op: "project-config", file: string]
	| [op: "mcp", request: McpRequest]
	| RecordRequest
	| [op: "files", operation: FileServiceRequest]
	| [op: "skill-content", path: string]
	| [op: "agent-cwd", input: string]
	| [op: "model-shell", call: ModelShellRequest]
	| [op: "git-revision"]
	| [op: "worktree-git", args: string[]]
	| [op: "which", command: string]
	| [op: "project-tool-defaults" | "trust-resources" | "workspace-is-directory"]
	| [op: "save-project-tool-defaults", tools: readonly string[]]
	| [op: "environment", names: readonly string[]]
	| [op: "shell-environment", names: readonly string[], cwd: string, venvPaths: string[], settings: RemoteShellSettings]
	| [op: "bash", command: string];
export type McpRequest = ["catalog"] | ["open", id: string, server: string]
	| ["send", id: string, message: JsonRpcMessage, headers?: Record<string, string>] | ["version", id: string, version: string];
export type McpSendFailure = { kind: "http"; status: number; message: string; body?: string }
	| { kind: "network"; message: string } | { kind: "session-expired" };
export type SessionRequest = Request | [op: "open-workspace", path: string];
export type RequestFrame = [id: number, ...request: SessionRequest | [op: "cancel"]];
export type Value = boolean | string | number | PreviewFileStat | WorkspaceInfo | GitRevision | null;
export type ResponseFrame = [id: number, op: "update"] | [id: number, op: "ok", value: Value] | [id: number, op: "data", base64: string] | [id: number, op: "error", code: string | null, message: string];
