import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import path from "node:path";

import { skipNativeIoError } from "../../../workspace/filesystem/kernel/native-error.ts";
import type { ShellToolsConfig } from "./config.ts";

export interface ShellSessionMetadata {
	sessionId: string;
	sessionFile?: string;
	provider?: string;
	model?: string;
	reasoningLevel: string;
}

const windows = process.platform === "win32";

export function compileEnvironmentNamePattern(source: string): RegExp {
	return new RegExp(source, windows ? "iu" : "u");
}

function comparisonKey(value: string): string {
	return windows ? value.toLowerCase() : value;
}

function virtualEnvironmentBin(root: string): string {
	return path.join(root, windows ? "Scripts" : "bin");
}

export function buildExecutionEnvironment(
	session: ShellSessionMetadata, config: ShellToolsConfig["environment"], virtualEnv: string | undefined, managedBin?: string,
): NodeJS.ProcessEnv {
	// 值缺失的托管变量也不从宿主继承。
	const overrides: NodeJS.ProcessEnv = {
		PI_SESSION_ID: session.sessionId,
		PI_SESSION_FILE: config.expose_pi_session_file ? session.sessionFile : undefined,
		PI_PROVIDER: session.provider,
		PI_MODEL: session.model,
		PI_REASONING_LEVEL: session.reasoningLevel,
	};
	return shellEnvironment(config, overrides, virtualEnv, managedBin);
}

export function buildUserEnvironment(virtualEnv: string | undefined, managedBin?: string) {
	return shellEnvironment({ inherit: true, remove_name_regex: [] }, {}, virtualEnv, managedBin);
}

function shellEnvironment(
	config: Pick<ShellToolsConfig["environment"], "inherit" | "remove_name_regex">,
	overrides: NodeJS.ProcessEnv, virtualEnv: string | undefined, managedBin?: string,
): NodeJS.ProcessEnv {
	if (virtualEnv !== undefined) {
		overrides.PYTHONHOME = undefined;
		overrides.VIRTUAL_ENV = virtualEnv;
		// 没有安装 pip 的 venv 也不能向后回退并修改全局环境。
		overrides.PIP_REQUIRE_VIRTUALENV = "1";
	}

	const env: NodeJS.ProcessEnv = Object.create(null);
	if (config.inherit) {
		const managed = new Set(Object.keys(overrides).map(comparisonKey));
		for (const [name, value] of Object.entries(process.env)) {
			if (managed.has(comparisonKey(name)) || config.remove_name_regex.some(rule => rule.test(name))) continue;
			env[name] = value;
		}
	}
	for (const [name, value] of Object.entries(overrides)) {
		if (value !== undefined) env[name] = value;
	}

	if (!managedBin && virtualEnv === undefined) return env;
	const pathKey = windows ? Object.keys(env).find(name => name.toLowerCase() === "path") ?? "PATH" : "PATH";
	const inherited = env[pathKey];
	const prefix: string[] = [];
	if (virtualEnv !== undefined) prefix.push(virtualEnvironmentBin(virtualEnv));
	if (managedBin && !inherited?.split(path.delimiter).some(entry => comparisonKey(entry) === comparisonKey(managedBin))) prefix.push(managedBin);
	if (prefix.length) env[pathKey] = [...prefix, inherited].filter(Boolean).join(path.delimiter);
	return env;
}

export async function resolvePythonVirtualEnvironment(cwd: string, configuredPaths: readonly string[]): Promise<string | undefined> {
	for (const candidate of configuredPaths) {
		const root = path.resolve(cwd, candidate);
		const interpreter = path.join(virtualEnvironmentBin(root), windows ? "python.exe" : "python");
		try {
			if (!(await stat(path.join(root, "pyvenv.cfg"))).isFile()) continue;
			if (!(await stat(interpreter)).isFile()) continue;
			await access(interpreter, constants.X_OK);
			return root;
		} catch (error) { skipNativeIoError(error); }
	}
}
