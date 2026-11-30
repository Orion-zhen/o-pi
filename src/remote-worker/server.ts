import { realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { hasPathSeparator, isFullyQualifiedPath } from "../harness/filesystem/kernel/access-policy.ts";
import { captureGitRevision } from "../harness/telemetry/revision.ts";
import { resolvePythonVirtualEnvironment } from "../harness/shell-runtime/environment.ts";
import { worktreeGit } from "../harness/git-worktree/command.ts";
import { findLspExecutable } from "../harness/lsp/executable.ts";
import { projectPromptTemplates } from "../harness/prompt-resources/discovery.ts";
import type { ProjectText } from "../harness/project-resources/text.ts";
import { projectAgentFiles } from "../harness/subagent/definitions.ts";
import { resolveAgentCwd } from "../harness/subagent/cwd.ts";
import { writeAgentResult } from "../harness/subagent/persist.ts";
import { loadWorkspaceInstructions } from "../harness/system-prompt/project-context.ts";
import { projectSkillHeaders, readProjectSkill } from "../harness/skill-context/project-headers.ts";
import { readProjectToolDefaults, saveProjectToolDefaults } from "../harness/tool-defaults/project.ts";
import type { Request, Value } from "./protocol.ts";
import { workspaceFiles } from "./file-service.ts";
import { shellEnvironmentData, modelShellEnvironment, resolveBashExecutable } from "./environment.ts";
import { createModelShell, executeBash } from "./command.ts";
import type { BoundWorkspace, Reply } from "./stdio.ts";
import { fileRequest } from "./files.ts";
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
	const files = workspaceFiles(root);
	const modelShell = createModelShell(bashPath);

	async function handle(request: Request, signal: AbortSignal, reply: Reply): Promise<Value | void> {
		const { output, update } = reply;
		const json = (value: unknown) => output(Buffer.from(JSON.stringify(value)));
		async function record(value: unknown) {
			await json(value);
			await update();
		}
		async function resources(entries: AsyncIterable<ProjectText | string>) {
			for await (const entry of entries) {
				signal.throwIfAborted();
				await record(entry);
			}
		}
		switch (request[0]) {
			case "files": return json(await files.handle(request[1], signal, record));
			case "project-tool-defaults": return json((await readProjectToolDefaults(root)) ?? null);
			case "save-project-tool-defaults": {
				const tools = request[1];
				if (!Array.isArray(tools) || !tools.every(name => typeof name === "string")) throw new Error("Invalid tool selection");
				return json(await saveProjectToolDefaults(root, tools, signal));
			}
			case "project-instructions": return resources(loadWorkspaceInstructions(root));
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
			case "read": case "list": case "preview-read": case "stat": case "lstat": case "realpath": case "preview-stat":
				return fileRequest(root, request, output, signal);
			case "environment": {
				const entries = request[1].flatMap(name => process.env[name] === undefined ? [] : [`${name}=${process.env[name]}\0`]);
				return output(Buffer.from(entries.join("")));
			}
			case "shell-environment": {
				const [, names, cwd, venvPaths, settings] = request;
				const virtualEnv = await resolvePythonVirtualEnvironment(cwd, venvPaths);
				const env = modelShellEnvironment({ ...settings, ...(virtualEnv && { virtualEnv }) });
				await output(shellEnvironmentData(env, names));
				return virtualEnv;
			}
			default: throw new Error("Unknown worker request");
		}
	}

	return { info: { platform: process.platform, homeDirectory, root, temporaryDirectory: tmpdir() }, handle, dispose: files.dispose };
}
