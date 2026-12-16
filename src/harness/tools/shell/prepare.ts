import type { WorkspaceSite } from "../../workspace/site.ts";
import type { ToolContext } from "../../session/tools/context.ts";
import type { ExecuteShellRuntime, ShellExecutionResult } from "./types.ts";
import type { ShellSkillSite, SkillResourceError } from "./skill-resource.ts";
import type { Askpass } from "./runtime/askpass.ts";
import { loadShellToolsConfig, type ShellToolsConfig } from "./runtime/config.ts";
import type { ShellSessionMetadata } from "./runtime/environment.ts";
import type { ShellName } from "./runtime/platform.ts";
import { resolveShellSkillPaths } from "./skill-paths.ts";

export interface ShellParams {
	command: string;
	timeout?: number;
	workdir?: string;
}

type RunShell = (runtime: ExecuteShellRuntime) => Promise<ShellExecutionResult>;

interface PreparedShell {
	env: NodeJS.ProcessEnv;
	run: RunShell;
	withAskpass?(command: string, ask: Askpass): RunShell;
}

export interface ShellBackend {
	runUserBash(command: string, ctx: ToolContext, onData: (data: Buffer) => void, skills: ShellSkillSite): Promise<number>;
	prepare(call: { shell: ShellName; command: string; source: string; cwd: string; timeout: number; config: ShellToolsConfig;
		session: Omit<ShellSessionMetadata, "sessionFile">; hostSessionFile: string; signal: AbortSignal | undefined }): Promise<PreparedShell>;
}

interface ShellWorkspace extends ShellBackend, Pick<WorkspaceSite, "hasPowerShell" | "paths" | "cwd"> {
	skills: ShellSkillSite;
}

function powerShellCommand(source: string): string {
	const script = `${source}
;
if ($?) { exit 0 }
if ($PSVersionTable.PSVersion.Major -eq 5 -and $LASTEXITCODE -eq 0 -and $Error[0].FullyQualifiedErrorId -like 'NativeCommandError*') { exit 0 }
exit 1`;
	return `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
. ([scriptblock]::Create('${script.replace(/['\u2018-\u201b]/gu, "$&$&")}'))`;
}

export function createShellCalls(site: ShellWorkspace) {
	// Pi 在 tool_call 和 execute 中使用同一个参数对象。只执行一次已经审批的快照。
	const saved = new WeakMap<ShellParams, RunShell>();

	async function prepare(shell: ShellName, params: ShellParams, ctx: ToolContext, signal = ctx.signal) {
		const script = await resolveShellSkillPaths(shell, params, ctx, site.skills, signal);
		if (script.kind === "error") return script;
		const config = await loadShellToolsConfig();
		const cwd = site.paths.resolve(site.cwd(ctx), script.workdir ?? ".");
		const { sessionManager, model, thinkingLevel } = ctx;
		const session = { sessionId: sessionManager.getSessionId(), reasoningLevel: thinkingLevel,
			...(model && { provider: model.provider, model: model.id }) };
		const command = shell === "powershell" ? powerShellCommand(script.command) : script.command;
		const bound = await site.prepare({ shell, command, source: params.command, cwd, config, session, hostSessionFile: sessionManager.getSessionFile(), signal,
			timeout: params.timeout ?? config.default_timeout_seconds });
		return {
			...bound, kind: script.kind, command: script.command, cwd,
			approve(run: RunShell) { saved.set(params, run); },
		};
	}

	return {
		hasPowerShell: site.hasPowerShell, prepare,
		runUserBash(command: string, ctx: ToolContext, onData: (data: Buffer) => void) {
			return site.runUserBash(command, ctx, onData, site.skills);
		},
		async execute(shell: ShellName, input: ShellParams, ctx: ToolContext, runtime: ExecuteShellRuntime) {
			const approved = saved.get(input);
			if (approved) {
				saved.delete(input);
				return approved(runtime);
			}
			const call = await prepare(shell, input, ctx, runtime.signal);
			return call.kind === "error" ? skillResourceErrorResult(shell, call) : call.run(runtime);
		},
	};
}

export type ShellCalls = ReturnType<typeof createShellCalls>;

function skillResourceErrorResult(shell: ShellName, error: SkillResourceError): ShellExecutionResult {
	const code = error.code === "invalid-locator" ? "INVALID_SKILL_RESOURCE" : "SKILL_RESOURCE_ACCESS_DENIED";
	return {
		content: [
			`<error tool="${shell}" code="${code}">`,
			escapeXmlText(error.message),
			`Path: ${escapeXmlText(error.path)}`,
			"</error>",
		].join("\n"),
		structuredContent: {
			output: error.message, status: "exited", exit_code: 126,
			wall_time_seconds: 0, truncated: false, capture_complete: true,
		},
		details: {
			status: "exited", exit_code: 126, duration_ms: 0,
			output_state: "complete", output_format: "text", total_lines: 0,
			returned_lines: 0, total_bytes: 0, returned_bytes: 0, capture_complete: true,
		},
	};
}

function escapeXmlText(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
