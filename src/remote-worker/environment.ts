import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";
import { buildExecutionEnvironment, compileEnvironmentNamePattern } from "../harness/shell-tools/runtime/environment.ts";
import type { RemoteShellEnvironment } from "../harness/remote-workspaces/protocol.ts";

/** 只按worker的登录 PATH 选择解释器，虚拟环境和过滤设置仅作用于命令。 */
export function resolveBashExecutable(): string {
	for (const dir of process.env.PATH?.split(delimiter) ?? []) {
		const file = resolve(dir, "bash");
		try {
			accessSync(file, constants.X_OK);
			if (statSync(file).isFile()) return file;
		} catch (error) {
			if (error instanceof Error && "code" in error
				&& ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(String(error.code))) continue;
			throw error;
		}
	}
	throw new Error("Remote workspace requires Bash in PATH");
}

export function modelShellEnvironment(spec: RemoteShellEnvironment): NodeJS.ProcessEnv {
	return buildExecutionEnvironment(spec.session, {
		inherit: spec.inherit,
		remove_name_regex: spec.removeNames.map(compileEnvironmentNamePattern),
		expose_pi_session_file: false,
	}, spec.virtualEnv);
}

export function shellEnvironmentVariables(env: NodeJS.ProcessEnv, names: readonly string[]): NodeJS.ProcessEnv {
	const key = (name: string) => process.platform === "win32" ? name.toUpperCase() : name;
	const requested = new Set(names.map(key));
	const variables: NodeJS.ProcessEnv = Object.create(null);
	for (const [name, value] of Object.entries(env)) {
		if (requested.has(key(name))) variables[name] = value;
		else if (name.startsWith("BASH_FUNC_") || name.toUpperCase().startsWith("GIT_")) variables[name] = "";
	}
	return variables;
}
