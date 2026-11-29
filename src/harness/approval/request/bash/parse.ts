import path from "node:path";
import { getShellConfig } from "@earendil-works/pi-coding-agent";
import type { ApprovalUnit, ShellApprovalRequest, ShellPipeline } from "../../types.ts";
import { isSystemTemporaryDescendant, normalizeTargetPath } from "../path.ts";
import { analyzeBashScript, type BashRuntime } from "./analysis.ts";
import { hasStartupHooks } from "./startup.ts";
import { normalizeSource } from "./syntax.ts";

interface BashExecutionInput {
	cwd: string;
	command: string;
	env: Readonly<NodeJS.ProcessEnv>;
}

export async function buildBashApprovalRequest(command: string, { cwd: workdir, command: script, env }: BashExecutionInput,
	options: { askpass?: boolean; signal?: AbortSignal | undefined; runtime?: BashRuntime | undefined } = {},
): Promise<ShellApprovalRequest> {
	const { askpass = false, signal } = options;
	const runtime = options.runtime ?? {
		bash: /(?:^|[/\\])bash(?:\.exe)?$/iu.test(getShellConfig().shell),
		pathApi: path, isTemporaryPath: isSystemTemporaryDescendant,
		mayReadBashrc: env.SSH_CLIENT !== undefined || env.SSH2_CLIENT !== undefined,
	};
	const cwd = normalizeTargetPath(".", workdir, runtime.pathApi);
	const used = new Map<string, string | null>();
	const unknownStartup = hasStartupHooks(env);
	const startup = unknownStartup ? undefined : { env, used };
	const pipelines: ShellPipeline[] = [];
	const units: ApprovalUnit[] = [];
	async function inspect(source: string, requireOpaque: boolean) {
		const parsedUnits: ApprovalUnit[] = [];
		const inspectSudo = source === script && askpass;
		const parsed = await analyzeBashScript(source, cwd, { units: parsedUnits, pipelines, signal }, startup, inspectSudo, runtime);
		const opaque = !parsed || requireOpaque;
		units.push(...parsedUnits);
		if (opaque || parsedUnits.length === 0) units.push({
			action: "execute", target: { kind: "command", value: normalizeSource(source) }, remember: true,
			...(opaque && { analysisFact: "shell.run-opaque-input" }),
		});
		return parsed?.askpassCommand;
	}
	let askpassCommand = await inspect(command, unknownStartup);
	if (script !== command) {
		askpassCommand = await inspect(script, false);
		units.push({ action: "execute", target: { kind: "command", value: command }, remember: false });
	}
	return {
		tool: "bash", cwd,
		detail: { command, ...(used.size ? { environment: Object.fromEntries(used) } : {}) },
		units, pipelines, ...(askpassCommand && { askpassCommand }),
		allowSessionMemory: !askpassCommand && used.size === 0 && !unknownStartup,
	};
}
