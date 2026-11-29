import { posix } from "node:path";
import { isSshRoot, type SshTarget } from "./target.ts";
import { sshBash, sshGit } from "./transport/commands.ts";
import { remoteString, SshFileSystem } from "./transport/filesystem.ts";
import type { WorkspaceInfo } from "./transport/protocol.ts";
import { startSshSession, type SshSession } from "./transport/session.ts";
import { modelShellClient } from "./transport/model-shell.ts";
import type { ProjectText } from "../prompt-resources/project-text.ts";

function workspaceInfo(value: unknown): WorkspaceInfo {
	if (!value || typeof value !== "object" || !("platform" in value && "homeDirectory" in value && "root" in value && "temporaryDirectory" in value)) {
		throw new Error("Invalid SSH workspace");
	}
	const { platform } = value;
	if (typeof platform !== "string" || !/^[a-z][a-z0-9]*$/u.test(platform) || platform === "win32") throw new Error("Invalid SSH workspace platform");
	const homeDirectory = remoteString(value.homeDirectory);
	const root = value.root;
	if (!posix.isAbsolute(homeDirectory) || !isSshRoot(root)) throw new Error("Invalid SSH workspace paths");
	// 标识由远端 Node 提供，不按宿主已知的平台名筛选 Unix 工作区。
	return { platform: platform as NodeJS.Platform, homeDirectory, root, temporaryDirectory: remoteString(value.temporaryDirectory) };
}

export async function openSshWorkspace(target: SshTarget, signal?: AbortSignal) {
	const { host } = target;
	signal?.throwIfAborted();
	const session = startSshSession(host);
	const abort = () => { void session.dispose(); };
	signal?.addEventListener("abort", abort, { once: true });
	try {
		const info = workspaceInfo(await session.request(["workspace", target.path]));
		const native = new SshFileSystem(session);
		return {
			...info,
			host,
			native,
			async hasTrustResources() {
				const result = await session.request(["trust-resources", info.root]);
				if (typeof result !== "boolean") throw new Error("Invalid SSH project resource check");
				return result;
			},
			instructions: () => projectTexts(session, "project-instructions", info.root),
			skillHeaders: () => projectTexts(session, "skill-headers", info.root),
			bash: sshBash(session, info.root),
			async worktreeGit(args: string[], signal: AbortSignal) {
				const chunks: Buffer[] = [];
				let size = 0;
				const code = await session.request(["worktree-git", info.root, args], bytes => {
					if ((size += bytes.length) > 4 * 1024 * 1024) throw new Error("Oversized SSH Git response");
					chunks.push(bytes);
				}, signal);
				signal.throwIfAborted();
				if (typeof code !== "number" || !Number.isInteger(code)) throw new Error("Invalid Git exit status");
				const text = Buffer.concat(chunks).toString();
				return { code, stdout: code === 0 ? text : "", stderr: code !== 0 ? text : "" };
			},
			async previewVersion(name: string, signal: AbortSignal) {
				const version = await session.request(["preview-version", info.root, name], undefined, signal);
				signal.throwIfAborted();
				return version === null ? null : remoteString(version);
			},
			async readPreviewBlock(name: string, version: string, position: number, length: number, signal: AbortSignal) {
				const buffer = Buffer.alloc(length);
				let count = 0;
				await session.request(["preview-read", info.root, name, version, position, length], bytes => {
					buffer.set(bytes, count);
					count += bytes.length;
				}, signal);
				signal.throwIfAborted();
				return buffer.subarray(0, count);
			},
			async executable(command: string) {
				const value = await session.request(["which", info.root, command]);
				return value === null ? null : remoteString(value);
			},
			git: (args: string[], signal?: AbortSignal) => sshGit(session, info.homeDirectory, args, signal),
			runModelShell: modelShellClient(session),
			realpathExisting: (path: string, signal?: AbortSignal) => native.realpath(path, signal && { signal }),
			connectLsp: session.connectLsp,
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

async function projectTexts(session: SshSession, operation: "project-instructions" | "skill-headers", root: string): Promise<ProjectText[]> {
	const chunks: Buffer[] = [];
	await session.request([operation, root], bytes => chunks.push(bytes));
	const files: unknown = JSON.parse(Buffer.concat(chunks).toString());
	if (!Array.isArray(files) || !files.every((file: unknown): file is ProjectText =>
		typeof file === "object" && file !== null && "content" in file && typeof file.content === "string"
		&& "path" in file && typeof file.path === "string" && posix.isAbsolute(file.path) && !file.path.includes("\0"))) {
		throw new Error("Invalid SSH project resources");
	}
	return files;
}
