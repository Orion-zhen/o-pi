import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";
import { buildExecutionEnvironment } from "../../shell-runtime/environment.ts";
import type { RemoteShellEnvironment } from "./protocol.ts";

export const loginPath = process.env.PATH?.split(delimiter) ?? [];
let bashExecutable: string | undefined;

/** 只按辅助进程的登录 PATH 选择解释器，虚拟环境和过滤设置仅作用于命令。 */
export function resolveBashExecutable(): string {
	if (bashExecutable) return bashExecutable;
	for (const dir of loginPath) {
		const file = resolve(dir, "bash");
		try {
			accessSync(file, constants.X_OK);
			if (statSync(file).isFile()) {
				bashExecutable = file;
				return file;
			}
		} catch { /* 继续检查后续 PATH 项。 */ }
	}
	throw new Error("SSH workspace requires Bash in PATH");
}

export function modelShellEnvironment(spec: RemoteShellEnvironment): NodeJS.ProcessEnv {
	return buildExecutionEnvironment(spec.session, {
		inherit: spec.inherit,
		remove_name_regex: spec.removeNames.map(pattern => new RegExp(pattern, "u")),
		expose_pi_session_file: false,
	}, spec.virtualEnv);
}

export function bashEnvironmentData(env: NodeJS.ProcessEnv, names: readonly string[], startup: boolean): Buffer {
	const requested = new Set(names);
	const entries = [];
	for (const [name, value] of Object.entries(env)) {
		if (requested.has(name)) entries.push(`${name}=${value}\0`);
		else if (startup && (name.startsWith("BASH_FUNC_") || name.toUpperCase().startsWith("GIT_"))) entries.push(`${name}=\0`);
	}
	return Buffer.from(entries.join(""));
}
