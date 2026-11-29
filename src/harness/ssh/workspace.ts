import { parseGitRevision } from "../telemetry/projection.ts";
import { RemoteFileTools } from "./transport/file-tools.ts";
import { posix } from "node:path";
import { isSshRoot, type SshTarget } from "./target.ts";
import { sshBash } from "./transport/commands.ts";
import { remoteString, SshFileSystem } from "./transport/filesystem.ts";
import type { UnpersistedSubagentRunResult } from "../subagent/types.ts";
import type { WorkspaceInfo } from "../../remote-worker/protocol.ts";
import { startSshSession } from "./transport/session.ts";
import { sshProjectResources } from "./transport/project-resources.ts";

function workspaceInfo(value: unknown): WorkspaceInfo {
	if (!value || typeof value !== "object" || !("platform" in value && "homeDirectory" in value && "root" in value && "temporaryDirectory" in value)) {
		throw new Error("Invalid SSH workspace");
	}
	const { platform } = value;
	if (typeof platform !== "string" || !/^[a-z][a-z0-9]*$/u.test(platform) || platform === "win32") throw new Error("Invalid SSH workspace platform");
	const homeDirectory = remoteString(value.homeDirectory);
	const root = value.root;
	if (!posix.isAbsolute(homeDirectory) || !isSshRoot(root)) throw new Error("Invalid SSH workspace paths");
	// 标识由worker 提供，不按宿主已知的平台名筛选 Unix 工作区。
	return { platform: platform as NodeJS.Platform, homeDirectory, root, temporaryDirectory: remoteString(value.temporaryDirectory) };
}

export async function openSshWorkspace(target: SshTarget, signal?: AbortSignal) {
	const { host } = target;
	signal?.throwIfAborted();
	const session = startSshSession(host);
	const abort = () => { void session.dispose(); };
	signal?.addEventListener("abort", abort, { once: true });
	try {
		const info = workspaceInfo(await session.request(["open-workspace", target.path]));
		const native = new SshFileSystem(session);
		return {
			...info,
			paths: posix,
			host,
			native,
			async hasTrustResources() {
				const result = await session.request(["trust-resources"]);
				if (typeof result !== "boolean") throw new Error("Invalid SSH project resource check");
				return result;
			},
			...sshProjectResources(session),
			async resolveAgentCwd(input: string, signal?: AbortSignal) {
				const cwd = await session.request(["agent-cwd", input], undefined, signal);
				signal?.throwIfAborted();
				if (!isSshRoot(cwd)) throw new Error("Invalid SSH agent directory");
				return cwd;
			},
			async writeAgentResult(result: UnpersistedSubagentRunResult, index: number) {
				const file = remoteString(await session.request(["agent-result", result, index]));
				if (!posix.isAbsolute(file)) throw new Error("Invalid SSH result path");
				return file;
			},
			bash: sshBash(session),
			async worktreeGit(args: string[], signal: AbortSignal) {
				const { value: code, bytes } = await session.collect(["worktree-git", args], 4 * 1024 * 1024, signal);
				signal.throwIfAborted();
				if (typeof code !== "number" || !Number.isInteger(code)) throw new Error("Invalid Git exit status");
				return { code, output: bytes.toString() };
			},
			async executable(command: string) {
				const value = await session.request(["which", command]);
				return value === null ? null : remoteString(value);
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
