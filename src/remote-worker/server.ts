import { realpathSync, statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { resolveWorkspacePath } from "../harness/filesystem/kernel/workspace-path.ts";
import { directoryExists } from "../harness/filesystem/platform/node/native-filesystem.ts";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { hasPathSeparator, isFullyQualifiedPath } from "../harness/filesystem/kernel/access-policy.ts";
import { captureGitRevision } from "../harness/telemetry/revision.ts";
import { resolvePythonVirtualEnvironment } from "../harness/shell-tools/runtime/environment.ts";
import { worktreeGit } from "../harness/git-worktree/command.ts";
import { findLspExecutable } from "../harness/lsp/executable.ts";
import { projectPromptTemplates } from "../harness/prompt-resources/discovery.ts";
import type { ProjectText } from "../harness/project-resources/text.ts";
import { projectAgentFiles } from "../harness/subagent/definitions.ts";
import { resolveAgentCwd } from "../harness/subagent/cwd.ts";
import { writeAgentResult } from "../harness/subagent/persist.ts";
import { workspacePromptFiles } from "../harness/system-prompt/project-context.ts";
import { projectSkillHeaders, readProjectSkill } from "../harness/skill-context/project-headers.ts";
import { readProjectToolDefaults, saveProjectToolDefaults } from "../harness/tool-defaults/project.ts";
import type { Request, Value } from "../harness/ssh/protocol.ts";
import { workspaceMcp } from "./mcp.ts";
import { workspaceFiles } from "./file-service.ts";
import { shellEnvironmentVariables, modelShellEnvironment, resolveBashExecutable } from "./environment.ts";
import { createModelShell, executeBash } from "./command.ts";
import type { BoundWorkspace, Reply } from "./stdio.ts";
import { listDirectory, regularFileStat, readAttachment, readVersionedFile } from "./files.ts";
import { sendProjectConfig } from "./project-config.ts";
import { hasRemoteTrustResources } from "./trust.ts";

export function openWorkspace(input: string): BoundWorkspace {
	const homeDirectory = process.platform === "win32" ? homedir() : process.env.HOME;
	if (homeDirectory === undefined || !isFullyQualifiedPath(homeDirectory, path)) throw new Error("SSH workspace requires an absolute HOME");
	const bashPath = process.platform === "win32" ? undefined : resolveBashExecutable();
	// 不用 path.join 或 resolve，以免在解析符号链接前折叠 ..。
	const fromHome = input === "~" || input.startsWith("~") && hasPathSeparator(input.slice(1, 2), path) ? input.slice(2) : input;
	const absolute = path.isAbsolute(input) ? input : `${homeDirectory}${path.sep}${fromHome}`;
	const root = realpathSync.native(absolute);
	if (!statSync(root).isDirectory()) throw new Error(`Not a workspace directory: ${absolute}`);
	const workspacePath = (name: string) => resolveWorkspacePath(root, name, path, realpath);
	const files = workspaceFiles(root);
	const mcp = workspaceMcp(root);
	const modelShell = createModelShell(bashPath);

	const handle = async (request: Request, signal: AbortSignal, reply: Reply): Promise<Value | void> => {
		const { output, json, update } = reply;
		async function resources(entries: AsyncIterable<ProjectText | string>) {
			for await (const entry of entries) {
				signal.throwIfAborted();
				await json(entry);
				await update();
			}
		}
		switch (request[0]) {
			case "files": return files.handle(request[1], signal, reply);
			case "project-config": return sendProjectConfig(root, request[1], reply);
			case "mcp": return mcp(request[1], signal, reply);
			case "project-tool-defaults": return json((await readProjectToolDefaults(root)) ?? null);
			case "save-project-tool-defaults": {
				const tools = request[1];
				if (!Array.isArray(tools) || !tools.every(name => typeof name === "string")) throw new Error("Invalid tool selection");
				return json(await saveProjectToolDefaults(root, tools, signal));
			}
			case "project-prompt": return resources(workspacePromptFiles(root, request[1]));
			case "skill-headers": return resources(projectSkillHeaders(root));
			case "prompt-templates": return resources(projectPromptTemplates(root, request[1]));
			case "project-agents": return resources(projectAgentFiles(root));
			case "agent-cwd": return resolveAgentCwd(root, request[1]);
			case "agent-result": return writeAgentResult(request[1], request[2], signal);
			case "trust-resources": return hasRemoteTrustResources(root);
			case "skill-content": return output(await readProjectSkill(request[1]));
			case "which": return findLspExecutable(request[1], root);
			case "git-revision": return captureGitRevision(root);
			case "worktree-git": {
				const { code, output: text } = await worktreeGit(root, request[1], signal);
				await output(Buffer.from(text));
				return code;
			}
			case "bash": return executeBash(bashPath, request[1], root, signal, output);
			case "model-shell": return modelShell(request[1], signal, reply);
			case "read-attachment": return readAttachment(root, homeDirectory, request[1], output, signal);
			case "workspace-is-directory": return directoryExists(root, signal);
			case "list": return listDirectory(request[1], json, signal);
			case "realpath": return realpathSync.native(request[1]);
			case "preview-stat": return regularFileStat(await workspacePath(request[1]));
			case "preview-read": {
				const [, name, version, offset, length] = request;
				await readVersionedFile(await workspacePath(name), version, offset, length, output, signal);
				return;
			}
			case "environment": return json(Object.fromEntries(request[1].filter(name => Object.hasOwn(process.env, name)).map(name => [name, process.env[name]])));
			case "shell-environment": {
				const [, names, cwd, venvPaths, settings] = request;
				const virtualEnv = await resolvePythonVirtualEnvironment(cwd, venvPaths);
				const env = modelShellEnvironment({ ...settings, ...(virtualEnv && { virtualEnv }) });
				await json(shellEnvironmentVariables(env, names));
				return virtualEnv;
			}
			default: throw new Error("Unknown worker request");
		}
	};

	return { info: { platform: process.platform, homeDirectory, root, temporaryDirectory: tmpdir() }, handle, dispose: files.dispose };
}
