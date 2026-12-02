import { realpathSync, statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { resolveWorkspacePath } from "../harness/filesystem/kernel/workspace-path.ts";
import { directoryExists } from "../harness/filesystem/platform/node/native-filesystem.ts";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { isFullyQualifiedPath } from "../harness/filesystem/kernel/access-policy.ts";
import { captureGitRevision } from "../harness/telemetry/revision.ts";
import { resolvePythonVirtualEnvironment } from "../harness/shell-tools/runtime/environment.ts";
import { worktreeGit } from "../harness/git-worktree/command.ts";
import { findLspExecutable } from "../harness/lsp/executable.ts";
import { projectPromptTemplates } from "../harness/prompt-resources/discovery.ts";
import { projectAgentFiles } from "../harness/subagent/definitions.ts";
import { resolveAgentCwd } from "../harness/subagent/cwd.ts";
import { writeAgentResult } from "../harness/subagent/persist.ts";
import { workspacePromptFiles } from "../harness/system-prompt/project-context.ts";
import { projectSkillHeaders, readProjectSkill } from "../harness/skill-context/project-headers.ts";
import { readProjectToolDefaults, saveProjectToolDefaults } from "../harness/tool-defaults/project.ts";
import { workspaceMcp } from "./mcp.ts";
import { workspaceFiles } from "./file-service.ts";
import { shellEnvironmentVariables, modelShellEnvironment, resolveBashExecutable } from "./environment.ts";
import { createModelShell, executeBash } from "./command.ts";
import type { BoundWorkspace } from "./stdio.ts";
import { listDirectory, regularFileStat, readAttachment, readVersionedFile } from "./files.ts";
import { sendProjectConfig } from "./project-config.ts";
import { hasRemoteTrustResources } from "./trust.ts";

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

export function openWorkspace(input: string): BoundWorkspace {
	const { root, homeDirectory } = resolveWorkspaceDirectories(input);
	const bashPath = process.platform === "win32" ? undefined : resolveBashExecutable();
	const workspacePath = (name: string) => resolveWorkspacePath(root, name, path, realpath);
	const files = workspaceFiles(root);
	const mcp = workspaceMcp(root);
	const modelShell = createModelShell(bashPath);

	const handle: BoundWorkspace["handle"] = async (request, signal, reply) => {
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
			case "save-project-tool-defaults": {
				const tools = request[1];
				if (!Array.isArray(tools) || !tools.every(name => typeof name === "string")) throw new Error("Invalid tool selection");
				return json(await saveProjectToolDefaults(root, tools, signal));
			}
			case "project-prompt": return records(workspacePromptFiles(root, request[1]));
			case "skill-headers": return records(projectSkillHeaders(root));
			case "prompt-templates": return records(projectPromptTemplates(root, request[1]));
			case "project-agents": return records(projectAgentFiles(root));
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
			case "model-shell": {
				const call = request[1];
				if (call?.shell !== "bash" && call?.shell !== "powershell") throw new Error("Unknown model shell");
				return modelShell(call, signal, reply);
			}
			case "read-attachment": return readAttachment(root, homeDirectory, request[1], output, signal);
			case "workspace-is-directory": return directoryExists(root, signal);
			case "list": return records(listDirectory(request[1]));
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
