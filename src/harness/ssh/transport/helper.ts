import { bashEnvironmentData, modelShellEnvironment, resolveBashExecutable } from "./helper-environment.ts";
import { resolvePythonVirtualEnvironment } from "../../shell-runtime/environment.ts";
import { worktreeGit } from "../../worktree-git.ts";
import { execute, modelShell } from "./helper-command.ts";
import { once } from "node:events";
import { realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, sep } from "node:path";
import { feedLsp, findLspExecutable, serveLsp } from "./helper-lsp.ts";
import { jobs } from "./helper-jobs.ts";
import { openWrite, appendWrite, sealWrite, finishWrite, discardStages, fileRequest } from "./helper-files.ts";
import { loadWorkspaceInstructions } from "../../system-prompt/project-context.ts";
import { projectSkillHeaders } from "../../skill-context/project-headers.ts";
import { hasRemoteTrustResources } from "../trust-resources.ts";
import type { RequestFrame, ResponseFrame, WorkspaceInfo } from "./protocol.ts";

async function send(...frame: ResponseFrame) {
	if (!process.stdout.write(JSON.stringify(frame) + "\n")) await once(process.stdout, "drain");
}
async function data(id: number, bytes: Buffer) {
	// 一帧不超过宿主的 64 KiB 上限，等待写端腾出空间再读取后续输出。
	for (let at = 0; at < bytes.length; at += 32768) await send(id, "data", bytes.subarray(at, at + 32768).toString("base64"));
}
async function runJob<T>(id: number, run: (controller: AbortController) => Promise<T>) {
	const controller = new AbortController();
	jobs.set(id, { stop: () => controller.abort(Object.assign(new Error("aborted"), { code: "ABORT_ERR" })) });
	try { return await run(controller); }
	finally { jobs.delete(id); }
}

function openWorkspace(input: string): WorkspaceInfo {
	const homeDirectory = process.env.HOME;
	if (sep !== "/") throw new Error("SSH workspace requires POSIX paths");
	if (!homeDirectory || !isAbsolute(homeDirectory)) throw new Error("SSH workspace requires an absolute HOME");
	resolveBashExecutable();
	// 不用 path.join 或 resolve，以免在解析符号链接前折叠 ..。
	const absolute = isAbsolute(input) ? input : `${homeDirectory}/${input.replace(/^~(?:\/|$)/u, "")}`;
	const root = realpathSync.native(absolute);
	if (!statSync(root).isDirectory()) throw new Error(`Not a workspace directory: ${absolute}`);
	return { platform: process.platform, homeDirectory, root, temporaryDirectory: tmpdir() };
}

async function dispatch([id, ...request]: RequestFrame) {
	try {
		switch (request[0]) {
			case "trust-resources": await send(id, "ok", await hasRemoteTrustResources(request[1])); return;
			case "project-instructions":
			case "skill-headers": {
				const files = await (request[0] === "project-instructions" ? loadWorkspaceInstructions : projectSkillHeaders)(request[1]);
				await data(id, Buffer.from(JSON.stringify(files)));
				await send(id, "ok", null); return;
			}
			case "cancel": jobs.get(id)?.stop(); return;
			case "which": await send(id, "ok", await findLspExecutable(request[2], request[1])); return;
			case "worktree-git": {
				const result = await runJob(id, c => worktreeGit(request[1], request[2], c.signal));
				await data(id, Buffer.from(result.code === 0 ? result.stdout : result.stderr));
				await send(id, "ok", result.code); return;
			}
			case "exec": {
				const [, program, args, cwd] = request;
				await send(id, "ok", await runJob(id, c => execute(program, args, cwd, c.signal, b => data(id, b))));
				return;
			}
			case "model-shell":
				await runJob(id, c => modelShell(request[1], c, b => data(id, b), () => send(id, "update")));
				await send(id, "ok", null); return;
			case "read": case "list": case "preview-read":
				await send(id, "ok", await runJob(id, c => fileRequest(request, b => data(id, b), c.signal)));
				return;
			case "chunk": appendWrite(id, request[1]); return;
			case "write": openWrite(id, request[1], request[2]); await send(id, "ok", null); return;
			case "seal": sealWrite(request[1]); await send(id, "ok", null); return;
			case "finish-write": finishWrite(request[1], request[2]); await send(id, "ok", null); return;
			case "lsp": await serveLsp(id, request[1], request[2], b => data(id, b)); await send(id, "ok", null); return;
			case "feed": await feedLsp(request[1], request[2]); await send(id, "ok", null); return;
			case "environment":
				await data(id, bashEnvironmentData(process.env, request[1], false));
				await send(id, "ok", null); return;
			case "bash-environment": {
				const [, names, cwd, venvPaths, settings] = request;
				const virtualEnv = await resolvePythonVirtualEnvironment(cwd, venvPaths);
				const env = modelShellEnvironment({ ...settings, ...(virtualEnv && { virtualEnv }) });
				await data(id, bashEnvironmentData(env, names, true));
				await send(id, "ok", virtualEnv ?? null); return;
			}
			case "workspace": await send(id, "ok", openWorkspace(request[1])); return;
			default: await send(id, "ok", await fileRequest(request, b => data(id, b)));
		}
	} catch (e) {
		const code = e instanceof Error && "code" in e && typeof e.code === "string"
			&& ("syscall" in e || e.code === "ABORT_ERR" || e.code === "ESTALE") ? e.code : null;
		await send(id, "error", code, e instanceof Error ? e.message.slice(0, 1024) : String(e));
	}
}

/** 首行是本模块的 data URL。复用启动器的迭代器，保留同批到达的后续请求。 */
export async function serve(lines: AsyncIterable<string>) {
	process.once("exit", () => {
		try { for (const job of jobs.values()) job.stop(); } finally { discardStages(); }
	});
	const stop = () => process.exit(1);
	process.once("SIGHUP", stop);
	process.once("SIGTERM", stop);
	process.stdout.on("error", stop);
	for await (const line of lines) {
		const request: RequestFrame = JSON.parse(line);
		// 暂存文件的创建、追加和封存同步完成；流式操作让出事件循环以接收取消。
		void dispatch(request).catch(stop);
	}
	// stdin 的 EOF 结束整个会话，不等尚在运行的子进程。
	process.exit(0);
}
