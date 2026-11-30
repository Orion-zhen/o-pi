import type { PreviewSource } from "../filesystem/contracts/native.ts";
import { checkDeletedWorkspacePath, resolveWorkspacePath } from "../filesystem/kernel/workspace-path.ts";
import { parseGitRevision } from "../telemetry/projection.ts";
import type { LspConfigResult } from "../lsp/types.ts";
import { RemoteFileTools } from "./transport/file-tools.ts";
import path from "node:path";
import type { SshTarget } from "./target.ts";
import { sshMcp } from "./transport/mcp.ts";
import { sshShell } from "./transport/commands.ts";
import { SshFileSystem } from "./transport/filesystem.ts";
import { readRemoteAbsolutePath, readRemotePathString } from "./transport/path.ts";
import type { UnpersistedSubagentRunResult } from "../subagent/types.ts";
import { ATTACHMENT_MAX_BYTES, type WorkspaceInfo } from "../../remote-worker/protocol.ts";
import { startSshSession } from "./transport/session.ts";
import { sshProjectResources } from "./transport/project-resources.ts";

function workspaceInfo(value: unknown) {
	if (!value || typeof value !== "object" || !("platform" in value && "homeDirectory" in value && "root" in value && "temporaryDirectory" in value)) {
		throw new Error("Invalid SSH workspace");
	}
	const { platform } = value;
	if (platform !== "linux" && platform !== "darwin" && platform !== "win32") throw new Error("Invalid SSH workspace platform");
	const paths = platform === "win32" ? path.win32 : path.posix;
	const root = readRemoteAbsolutePath(value.root, paths);
	if (/[\r\n]/u.test(root)) throw new Error("Invalid SSH workspace directory");
	return {
		paths, platform,
		homeDirectory: readRemoteAbsolutePath(value.homeDirectory, paths),
		root,
		temporaryDirectory: readRemotePathString(value.temporaryDirectory),
	} satisfies WorkspaceInfo & { paths: typeof path };
}

export async function openSshWorkspace(target: SshTarget, signal?: AbortSignal) {
	const { host } = target;
	signal?.throwIfAborted();
	const connection = startSshSession(target);
	const abort = () => { void connection.dispose(); };
	signal?.addEventListener("abort", abort, { once: true });
	try {
		const { info: handshake, session } = await connection.handshake;
		signal?.throwIfAborted();
		const info = workspaceInfo(handshake);
		const native = new SshFileSystem(session, info.paths);
		const resources = sshProjectResources(session, info.paths);
		const realpathExisting = (target: string, signal?: AbortSignal) => native.realpath(target, signal && { signal });
		return {
			...info,
			host,
			native,
			workspacePath: (name: string) => resolveWorkspacePath(info.root, name, info.paths, realpathExisting),
			checkDeletedPath: (name: string, signal: AbortSignal) => checkDeletedWorkspacePath(info.root, name, info.paths, target => realpathExisting(target, signal)),
			async isWorkspaceDirectory(signal: AbortSignal) {
				const result = await session.request(["workspace-is-directory"], undefined, signal);
				signal.throwIfAborted();
				if (typeof result !== "boolean") throw new Error("Invalid SSH workspace directory check");
				return result;
			},
			async readAttachment(input: string) {
				const { value, bytes } = await session.collect(["read-attachment", input], ATTACHMENT_MAX_BYTES);
				return { path: readRemoteAbsolutePath(value, info.paths), bytes };
			},
			async hasTrustResources() {
				const result = await session.request(["trust-resources"]);
				if (typeof result !== "boolean") throw new Error("Invalid SSH project resource check");
				return result;
			},
			...resources,
			mcp: (trusted: Parameters<typeof sshMcp>[2]) => sshMcp(session, `${host}:${info.paths.join(info.root, ".pi", "mcp.json")}`, trusted),
			async resolveAgentCwd(input: string, signal?: AbortSignal) {
				const cwd = await session.request(["agent-cwd", input], undefined, signal);
				signal?.throwIfAborted();
				return readRemoteAbsolutePath(cwd, info.paths);
			},
			async writeAgentResult(result: UnpersistedSubagentRunResult, index: number) {
				return readRemoteAbsolutePath(await session.request(["agent-result", result, index]), info.paths);
			},
			shell: sshShell(session, info.paths),
			async worktreeGit(args: string[], signal: AbortSignal) {
				const { value: code, bytes } = await session.collect(["worktree-git", args], 4 * 1024 * 1024, signal);
				signal.throwIfAborted();
				if (typeof code !== "number" || !Number.isInteger(code)) throw new Error("Invalid Git exit status");
				return { code, output: bytes.toString() };
			},
			async executable(command: string) {
				const value = await session.request(["which", command]);
				return value === null ? null : readRemoteAbsolutePath(value, info.paths);
			},
			async gitRevision() {
				const value = await session.request(["git-revision"]);
				if (value === null) return;
				const revision = parseGitRevision(value);
				if (!revision) throw new Error("Invalid remote Git revision");
				return revision;
			},
			realpathExisting,
			async openPreview(name: string, signal: AbortSignal): Promise<PreviewSource | null> {
				const stat = await native.previewStat(name, signal);
				if (!stat) return null;
				return { size: stat.sizeBytes, version: stat.version,
					read: (position, length, signal) => native.readPreview(name, stat.version, position, length, signal),
					async close() {} };
			},
			fileTools: (loadLsp: () => Promise<LspConfigResult>) => new RemoteFileTools(session, loadLsp),
			closed: session.closed, disconnected: session.disconnected,
			dispose: session.dispose,
		};
	} catch (error) {
		await connection.dispose();
		signal?.throwIfAborted();
		throw error;
	} finally { signal?.removeEventListener("abort", abort); }
}
export type SshWorkspace = Awaited<ReturnType<typeof openSshWorkspace>>;
