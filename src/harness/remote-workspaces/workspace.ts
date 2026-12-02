import type { PreviewSource } from "../filesystem/contracts/native.ts";
import { checkDeletedWorkspacePath, resolveWorkspacePath } from "../filesystem/kernel/workspace-path.ts";
import type { GitRevision } from "../telemetry/types.ts";
import { isPlainRecord } from "../file-tools/pi/guards.ts";
import type { LspConfigResult } from "../lsp/types.ts";
import { RemoteFileTools } from "./client/file-tools.ts";
import { connections } from "./connections/registry.ts";
import type { RemoteTarget } from "./connections/target.ts";
import { remoteMcp } from "./client/mcp.ts";
import { remoteShell } from "./client/shell.ts";
import { RemoteFileSystem } from "./client/filesystem.ts";
import { readRemoteAbsolutePath } from "./client/path.ts";
import type { UnpersistedSubagentRunResult } from "../subagent/types.ts";
import { ATTACHMENT_MAX_BYTES } from "./protocol.ts";
import { openWorkerSession } from "./client/session.ts";
import { remoteProjectResources } from "./client/project-resources.ts";

const launchers = {
	ssh: () => import("./connections/ssh/launch.ts"),
	wsl: () => import("./connections/wsl/launch.ts"),
};

export async function openRemoteWorkspace(target: RemoteTarget, signal?: AbortSignal) {
	const protocol = connections[target.protocol];
	const launcher = await launchers[target.protocol]();
	signal?.throwIfAborted();
	const worker = launcher.launch(target.authority);
	const { info, session } = await openWorkerSession(worker, target.path, signal);
	const native = new RemoteFileSystem(session, info.paths);
	const realpathExisting = (target: string, signal?: AbortSignal) => native.realpath(target, signal && { signal });
	return {
		...info,
		target: { ...target, path: info.root },
		label: `${worker.label} ${target.authority}`,
		agentEnvironment: launcher.agentEnvironment,
		cliSyntax: protocol.cliSyntax,
		skillSourceId: launcher.skillSourceId(target.authority, info.root),
		native,
		workspacePath: (name: string) => resolveWorkspacePath(info.root, name, info.paths, realpathExisting),
		checkDeletedPath: (name: string, signal: AbortSignal) => checkDeletedWorkspacePath(info.root, name, info.paths, target => realpathExisting(target, signal)),
		async isWorkspaceDirectory(signal: AbortSignal) {
			const result = await session.request(["workspace-is-directory"], undefined, signal);
			signal.throwIfAborted();
			if (typeof result !== "boolean") throw new Error("Invalid remote workspace directory check");
			return result;
		},
		async readAttachment(input: string) {
			const { value, bytes } = await session.collect(["read-attachment", input], ATTACHMENT_MAX_BYTES);
			return { path: readRemoteAbsolutePath(value, info.paths), bytes };
		},
		async hasTrustResources() {
			const result = await session.request(["trust-resources"]);
			if (typeof result !== "boolean") throw new Error("Invalid remote project resource check");
			return result;
		},
		...remoteProjectResources(session, info.paths),
		mcp: (trusted: Parameters<typeof remoteMcp>[2]) => remoteMcp(session, `${target.authority}:${info.paths.join(info.root, ".pi", "mcp.json")}`, trusted),
		async resolveAgentCwd(input: string, signal?: AbortSignal) {
			const cwd = await session.request(["agent-cwd", input], undefined, signal);
			signal?.throwIfAborted();
			return readRemoteAbsolutePath(cwd, info.paths);
		},
		async writeAgentResult(result: UnpersistedSubagentRunResult, index: number) {
			return readRemoteAbsolutePath(await session.request(["agent-result", result, index]), info.paths);
		},
		shell: remoteShell(session, info.paths),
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
		async gitRevision() { return readGitRevision(await session.request(["git-revision"])); },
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
}
export type RemoteWorkspace = Awaited<ReturnType<typeof openRemoteWorkspace>>;

function readGitRevision(value: unknown): GitRevision | undefined {
	if (value === null) return;
	if (isPlainRecord(value)) {
		const { root, commit, dirty, dirty_diff_hash } = value;
		if (typeof root === "string" && typeof commit === "string") {
			if (dirty === false) return { root, commit, dirty };
			if (dirty === true && typeof dirty_diff_hash === "string") return { root, commit, dirty, dirty_diff_hash };
		}
	}
	throw new Error("Invalid remote Git revision");
}
