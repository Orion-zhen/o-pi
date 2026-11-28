import { posix } from "node:path";
import type { SshTarget } from "./target.ts";
import { sshBash, sshGit } from "./transport/commands.ts";
import { remoteString, SshFileSystem } from "./transport/filesystem.ts";
import type { WorkspacePaths } from "./transport/protocol.ts";
import { startSshSession, type SshSession } from "./transport/session.ts";
import { modelShellClient } from "./transport/model-shell.ts";
import type { ProjectText } from "../prompt-resources/project-text.ts";

function workspacePaths(value: unknown): WorkspacePaths {
	if (!value || typeof value !== "object" || !("homeDirectory" in value && "root" in value && "temporaryDirectory" in value)) {
		throw new Error("Invalid SSH workspace");
	}
	const homeDirectory = remoteString(value.homeDirectory);
	const root = remoteString(value.root);
	if (!posix.isAbsolute(homeDirectory) || !posix.isAbsolute(root)) throw new Error("Expected absolute SSH workspace paths");
	return { homeDirectory, root, temporaryDirectory: remoteString(value.temporaryDirectory) };
}

export async function openSshWorkspace(target: SshTarget) {
	const { host } = target;
	const session = startSshSession(host);
	try {
		const paths = workspacePaths(await session.request(["workspace", target.root ?? null]));
		const native = new SshFileSystem(session);
		return {
			...paths,
			platform: "linux" as const,
			host,
			native,
			instructions: () => projectTexts(session, "project-instructions", paths.root),
			skillHeaders: () => projectTexts(session, "skill-headers", paths.root),
			bash: sshBash(session, paths.root),
			git: (args: string[], signal?: AbortSignal) => sshGit(session, paths.homeDirectory, args, signal),
			runModelShell: modelShellClient(session),
			realpathExisting: (path: string, signal?: AbortSignal) => native.realpath(path, signal && { signal }),
			connectLsp: session.connectLsp,
			dispose: session.dispose,
		};
	} catch (error) {
		await session.dispose();
		throw error;
	}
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
