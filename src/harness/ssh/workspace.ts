import { parseGitRevision } from "../telemetry/projection.ts";
import { RemoteFileTools } from "./transport/file-tools.ts";
import path from "node:path";
import type { SshTarget } from "./target.ts";
import { sshShell } from "./transport/commands.ts";
import { SshFileSystem } from "./transport/filesystem.ts";
import { readRemoteAbsolutePath, readRemotePathString } from "./transport/path.ts";
import type { UnpersistedSubagentRunResult } from "../subagent/types.ts";
import type { WorkspaceInfo } from "../../remote-worker/protocol.ts";
import { startSshSession } from "./transport/session.ts";
import { sshProjectResources } from "./transport/project-resources.ts";

function workspaceInfo(value: unknown): WorkspaceInfo & { paths: typeof path } {
	if (!value || typeof value !== "object" || !("platform" in value && "homeDirectory" in value && "root" in value && "temporaryDirectory" in value)) {
		throw new Error("Invalid SSH workspace");
	}
	const { platform } = value;
	if (typeof platform !== "string" || !/^[a-z][a-z0-9]*$/u.test(platform)) throw new Error("Invalid SSH workspace platform");
	const paths = platform === "win32" ? path.win32 : path.posix;
	const root = readRemoteAbsolutePath(value.root, paths);
	if (/[\r\n]/u.test(root)) throw new Error("Invalid SSH workspace directory");
	return {
		paths, platform: platform as NodeJS.Platform,
		homeDirectory: readRemoteAbsolutePath(value.homeDirectory, paths),
		root,
		temporaryDirectory: readRemotePathString(value.temporaryDirectory),
	};
}

export async function openSshWorkspace(target: SshTarget, signal?: AbortSignal) {
	const { host } = target;
	signal?.throwIfAborted();
	const session = startSshSession(host);
	const abort = () => { void session.dispose(); };
	signal?.addEventListener("abort", abort, { once: true });
	try {
		const info = workspaceInfo(await session.request(["open-workspace", target.path]));
		const native = new SshFileSystem(session, info.paths);
		return {
			...info,
			host,
			native,
			async hasTrustResources() {
				const result = await session.request(["trust-resources"]);
				if (typeof result !== "boolean") throw new Error("Invalid SSH project resource check");
				return result;
			},
			...sshProjectResources(session, info.paths),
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
			realpathExisting: (path: string, signal?: AbortSignal) => native.realpath(path, signal && { signal }),
			fileTools: () => new RemoteFileTools(session),
			closed: session.closed, disconnected: session.disconnected,
			dispose: session.dispose,
		};
	} catch (error) {
		await session.dispose();
		signal?.throwIfAborted();
		throw error;
	} finally { signal?.removeEventListener("abort", abort); }
}
export type SshWorkspace = Awaited<ReturnType<typeof openSshWorkspace>>;
