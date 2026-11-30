import { existsSync } from "node:fs";
import path from "node:path";
import { getAgentDir, main, parseArgs, SessionManager, type Args, type ExtensionContext, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { isLocalPath, resolvePath } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/paths.js";
import { registerPromptPreparation } from "../extensions/system-prompt.ts";
import { createSshSession } from "./extension-session.ts";
import { registerWorkspaceTools, WORKSPACE_TOOLS } from "../extensions/workspace-tools.ts";
import type { LoadExtensions } from "../runtime/cli.ts";
import { createSessionToolSelection } from "../tool-defaults/initial.ts";
import { stageCliFiles } from "./cli-files.ts";
import { isSshSessionCwd } from "./session-cwd.ts";
import { prepareSshSessionDir } from "./session-dir.ts";
import { syncSshTrustResources } from "./trust-resources.ts";
import { parseSshTarget, SSH_TARGET_SYNTAX } from "./target.ts";
import { openSshWorkspace, type SshWorkspace } from "./workspace.ts";

const hostPathFlags = new Set(["-e", "--extension", "--skill", "--prompt-template", "--theme", "--system-prompt", "--append-system-prompt", "--session-dir", "--session", "--fork"]);
const sessionPath = /[/\\]|\.jsonl$/u;

/** 宿主资源相对于启动目录解析，会话 ID 和内联提示词保持原样。 */
function resolveHostArgs(args: string[], original: string): string[] {
	const sdkArgs = [...args];
	for (let i = 0; i < sdkArgs.length && sdkArgs[i] !== "--"; i++) {
		const flag = sdkArgs[i];
		if (!hostPathFlags.has(flag ?? "")) continue;
		const source = sdkArgs[++i];
		if (!source) continue;
		if ((flag === "--session" || flag === "--fork") && !sessionPath.test(source)) continue;
		if ((flag === "--system-prompt" || flag === "--append-system-prompt") && !existsSync(source)) continue;
		if (isLocalPath(source)) sdkArgs[i] = resolvePath(source, original);
	}
	return sdkArgs;
}

function sshTui(workspace: SshWorkspace, resumeFlags: string[]) {
	let restoreOutput: (() => void) | undefined;
	const extension: InlineExtension = { name: "ssh-input", factory(pi) {
		let editor: ReturnType<typeof import("../../tui/editor/ssh-input.ts").installSshInput> | undefined;
		pi.on("session_start", async (_event, ctx) => {
			if (ctx.mode === "tui") editor = (await import("../../tui/editor/ssh-input.ts")).installSshInput(ctx.ui, workspace);
		});
		pi.on("input", event => editor?.input(event));
		pi.on("session_shutdown", async (event, ctx) => {
			editor?.dispose();
			editor = undefined;
			if (event.reason === "quit" && ctx.mode === "tui" && process.stdout.isTTY) {
				const { bindSshResumeHint } = await import("../../tui/shell/ssh-resume.ts");
				restoreOutput = bindSshResumeHint(ctx.sessionManager, `${workspace.host}:${workspace.root}`, resumeFlags);
			}
		});
	} };
	return { extension, dispose: () => restoreOutput?.() };
}

export async function runSshCli(args: string[], parsed: Args, value: string | boolean, loadExtensions: LoadExtensions): Promise<void> {
	if (typeof value !== "string") throw new Error(`Expected --ssh ${SSH_TARGET_SYNTAX}`);
	if (parsed.fileArgs.length && parsed.mode === "rpc") throw new Error("@file arguments are not supported in RPC mode");
	const original = process.cwd();
	const sdkArgs = resolveHostArgs(args, original);
	const workspace = await openSshWorkspace(parseSshTarget(value));
	try {
		const agentDir = getAgentDir();
		// 来自环境的相对配置目录必须在切换 cwd 前绑定，否则 SDK 和子进程会加载另一个目录。
		if (!path.isAbsolute(agentDir)) process.env.PI_CODING_AGENT_DIR = path.resolve(agentDir);
		const sessionDir = await prepareSshSessionDir(agentDir, workspace.host, workspace.root);
		process.chdir(sessionDir);
		try {
			const localState = process.cwd();
			if (parsed.session && sessionPath.test(parsed.session)) {
				const file = resolvePath(parsed.session, original);
				if (existsSync(file) && !isSshSessionCwd(SessionManager.open(file).getCwd(), localState)) {
					throw new Error("Session belongs to another workspace. Use --fork to start a branch here.");
				}
			}
			await runWorkspaceSession(workspace, localState, sdkArgs, parsed, loadExtensions);
		} finally { process.chdir(original); }
	} finally {
		await workspace.dispose();
	}
}

async function runWorkspaceSession(workspace: SshWorkspace, localState: string, args: string[], parsed: Args, loadExtensions: LoadExtensions) {
	const skills = !parsed.noSkills ? "discover" : parsed.skills?.length ? "explicit" : "off";
	const session = createSshSession(workspace, localState, { ...parsed, contextFiles: !parsed.noContextFiles, skills });
	const tui = sshTui(workspace, parseArgs(args).resumeFlags);
	const attachments = parsed.fileArgs.length ? await stageCliFiles(args, workspace) : undefined;
	try {
		let factories: InlineExtension[];
		if (parsed.noExtensions) {
			const bindSelection = createSessionToolSelection(parsed, session.loadDefaults);
			factories = [{ name: WORKSPACE_TOOLS, factory(pi) {
				// 适配器替换 SDK 的工具实现，不把这些工具额外加入默认选择。
				registerWorkspaceTools({ ...pi, registerTool(tool) { pi.registerTool({ ...tool, defaultActive: false }); } }, session.bind(pi));
				registerPromptPreparation(pi, session.prompt);
				bindSelection(pi, (_ctx, selection) => pi.setActiveTools(selection));
			} }];
		} else {
			factories = await loadExtensions({ startup: parsed, workspace: session }, { ...workspace, project: session.project });
		}
		if (attachments) factories.unshift(attachments.extension);
		if (parsed.projectTrustOverride === undefined) {
			const syncTrust = async () => syncSshTrustResources(localState, await workspace.hasTrustResources());
			await syncTrust();
			factories.push({ name: "ssh-project-trust", factory(pi) {
				const beforeSwitch = async (_event: unknown, ctx: ExtensionContext) => {
					try { await syncTrust(); }
					catch (error) {
						ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
						return { cancel: true };
					}
				};
				pi.on("session_before_switch", beforeSwitch);
				pi.on("session_before_fork", beforeSwitch);
				// 只有 TUI 会在原地重载后检查是否保存隐式信任。
				pi.on("session_shutdown", async (event, ctx) => { if (event.reason === "reload" && ctx.mode === "tui") await syncTrust(); });
			} });
		}
		factories.push(tui.extension);
		await main(["--no-context-files", "--session-dir", localState, ...args], { extensionFactories: factories });
	} finally {
		tui.dispose();
		await attachments?.dispose();
	}
}
