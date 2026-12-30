import { realpathSync, statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { resolveWorkspacePath } from "../harness/workspace/filesystem/kernel/workspace-path.ts";
import { directoryExists } from "../harness/workspace/filesystem/platform/node/native-filesystem.ts";
import type { Request, Value, WorkspaceInfo } from "../harness/workspace/remote/protocol.ts";
import { hostSite } from "../harness/workspace/site.ts";
import { hasRemoteSessionResources } from "../harness/workspace/trust/remote.ts";
import { isFullyQualifiedPath } from "../harness/platform/storage/paths.ts";
import { captureGitRevision } from "../harness/observability/telemetry/revision.ts";
import { worktreeGit } from "../harness/workspace/git-worktree.ts";
import { findLspExecutable } from "../harness/workspace/lsp/executable.ts";
import { projectPromptTemplates } from "../harness/context/templates/discovery.ts";
import { resolveAgentCwd } from "../harness/tools/subagent/cwd.ts";
import { workspacePromptFiles } from "../harness/context/system-prompt/project-context.ts";
import { projectSkillHeaders, readProjectSkill } from "../harness/context/skills/project-headers.ts";
import { readProjectToolDefaults, saveProjectToolDefaults } from "../harness/tools/defaults/project.ts";
import { workspaceMcp } from "./mcp.ts";
import { workspaceFiles } from "./file-service.ts";
import { createWorkerShell } from "./command.ts";
import type { Reply } from "./reply.ts";
import { listDirectory, regularFileStat, readVersionedFile } from "./files.ts";
import { sendProjectConfig } from "./project-config.ts";

function resolveWorkspaceDirectories(input: string) {
	const homeDirectory = process.platform === "win32" ? homedir() : process.env.HOME;
	if (homeDirectory === undefined || !isFullyQualifiedPath(homeDirectory, path)) throw new Error("Remote workspace requires an absolute HOME");
	// 不用 path.join 或 resolve，以免在解析符号链接前折叠 ..。
	const homePrefix = input === "~" || input.startsWith("~/") || input.startsWith(`~${path.sep}`);
	const fromHome = homePrefix ? input.slice(2) : input;
	const absolute = path.isAbsolute(input) ? input : `${homeDirectory}${path.sep}${fromHome}`;
	const root = realpathSync.native(absolute);
	if (!statSync(root).isDirectory()) throw new Error(`Not a workspace directory: ${absolute}`);
	return { root, homeDirectory };
}

export function openWorkspace(input: string) {
	const { root, homeDirectory } = resolveWorkspaceDirectories(input || process.cwd());
	const shell = createWorkerShell(root);
	const workspacePath = (name: string) => resolveWorkspacePath(root, name, path, realpath);
	const files = workspaceFiles(root);
	const mcp = workspaceMcp(root);

	async function handle(request: Request, signal: AbortSignal, reply: Reply): Promise<Value | void> {
		const { output, json, record } = reply;
		async function records(entries: AsyncIterable<unknown>) {
			for await (const entry of entries) {
				signal.throwIfAborted();
				await record(entry);
			}
		}
		switch (request[0]) {
			case "files": return files.handle(request[1], signal, reply);
			case "project-config": return sendProjectConfig(root, request[1], reply);
			case "mcp": return mcp(request[1], signal, reply);
			case "project-tool-defaults": return json((await readProjectToolDefaults(root)) ?? null);
			case "save-project-tool-defaults": return json(await saveProjectToolDefaults(root, request[1], signal));
			case "prompt-files": return records(workspacePromptFiles(root, request[1]));
			case "skill-headers": return records(projectSkillHeaders(root));
			case "prompt-templates": return records(projectPromptTemplates(root, request[1]));
			case "agent-cwd": return resolveAgentCwd(root, request[1]);
			case "trust-resources": return hasRemoteSessionResources(root, "worker");
			case "skill-content": return output(await readProjectSkill(request[1]));
			case "which": return findLspExecutable(request[1], root);
			case "git-revision": return captureGitRevision(root);
			case "worktree-git": {
				const { code, output: text } = await worktreeGit(root, request[1], signal);
				await output(Buffer.from(text));
				return code;
			}
			case "bash": return shell.manual(request[1], request[2], signal, output);
			case "model-shell": return shell.model(request[1], signal, reply);
			case "shell-environment": return shell.prepare(request[1], reply);
			case "environment": return json(shell.readEnvironment(request[1]));
			case "workspace-is-directory": return directoryExists(root, signal);
			case "list": return records(listDirectory(request[1]));
			case "realpath": return realpathSync.native(request[1]);
			case "save-temp-file": return hostSite.saveTempFile(request[1], Buffer.from(request[2], "base64"), signal);
			case "preview-stat": return regularFileStat(await workspacePath(request[1]));
			case "preview-read": {
				const [, name, version, offset, length] = request;
				return output(await readVersionedFile(await workspacePath(name), version, offset, length, signal));
			}
		}
		request satisfies never;
		throw new Error("Unknown worker request");
	}

	const { platform, agentDirectory, temporaryDirectory, canonicalTemporaryDirectory, hasPowerShell } = hostSite;
	const info: WorkspaceInfo = { platform, homeDirectory, agentDirectory, root, temporaryDirectory, canonicalTemporaryDirectory, hasPowerShell };
	return { info, handle, dispose: files.dispose };
}
