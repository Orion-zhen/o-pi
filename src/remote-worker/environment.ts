import { buildExecutionEnvironment, compileEnvironmentNamePattern } from "../harness/tools/shell/runtime/environment.ts";
import type { RemoteShellEnvironment } from "../harness/workspace/remote/protocol.ts";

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
