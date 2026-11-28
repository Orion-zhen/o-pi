import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import path from "node:path";

import type { ShellToolsConfig } from "./config.ts";

export interface ShellSessionMetadata {
	sessionId: string;
	sessionFile?: string;
	provider?: string;
	model?: string;
	reasoningLevel?: string;
}

function virtualEnvironmentBin(root: string): string {
	return path.join(root, process.platform === "win32" ? "Scripts" : "bin");
}

export function buildExecutionEnvironment(
	session: ShellSessionMetadata, config: ShellToolsConfig["environment"], virtualEnv: string | undefined, managedBin?: string,
): NodeJS.ProcessEnv {
	const env = createShellEnvironment(session, config, managedBin);
	if (virtualEnv !== undefined) {
		const pathKey = environmentKey(env, "PATH");
		env[pathKey] = [virtualEnvironmentBin(virtualEnv), env[pathKey]].filter(Boolean).join(path.delimiter);
		deleteEnvironmentVariable(env, "PYTHONHOME");
		deleteEnvironmentVariable(env, "VIRTUAL_ENV");
		deleteEnvironmentVariable(env, "PIP_REQUIRE_VIRTUALENV");
		setEnvironmentVariable(env, "VIRTUAL_ENV", virtualEnv);
		// 没有安装 pip 的 venv 也不能向后回退并修改全局环境。
		setEnvironmentVariable(env, "PIP_REQUIRE_VIRTUALENV", "1");
	}
	return env;
}

/** 并行检测配置的 Python 虚拟环境，并按路径顺序选择首个有效项。 */
export async function resolvePythonVirtualEnvironment(
	cwd: string,
	configuredPaths: readonly string[],
): Promise<string | undefined> {
	const interpreter = process.platform === "win32" ? "python.exe" : "python";
	const probes = configuredPaths.map(async (configuredPath): Promise<string | undefined> => {
		const root = path.resolve(cwd, configuredPath);
		const bin = virtualEnvironmentBin(root);
		try {
			const markerStat = await stat(path.join(root, "pyvenv.cfg"));
			if (!markerStat.isFile()) return undefined;
			const interpreterPath = path.join(bin, interpreter);
			const interpreterStat = await stat(interpreterPath);
			if (!interpreterStat.isFile()) return undefined;
			await access(interpreterPath, constants.X_OK);
			return root;
		} catch {
			return undefined;
		}
	});
	for (const probe of probes) {
		const candidate = await probe;
		if (candidate !== undefined) return candidate;
	}
	return undefined;
}

/** 按显式继承策略构造 shell 环境，并只暴露允许的当前会话 PI_* 元数据。 */
function createShellEnvironment(session: ShellSessionMetadata, config: ShellToolsConfig["environment"], managedBin?: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = Object.create(null);
	if (config.inherit) {
		for (const [name, value] of Object.entries(process.env)) {
			if (!config.remove_name_regex.some((rule) => rule.test(name))) env[name] = value;
		}
	}
	const pathKey = environmentKey(env, "PATH");
	const currentPath = env[pathKey] ?? "";
	const pathEntries = currentPath.split(path.delimiter).filter(Boolean);
	if (managedBin && !pathEntries.some((entry) => samePath(entry, managedBin))) {
		env[pathKey] = [managedBin, currentPath].filter(Boolean).join(path.delimiter);
	}
	for (const name of ["PI_SESSION_ID", "PI_SESSION_FILE", "PI_PROVIDER", "PI_MODEL", "PI_REASONING_LEVEL"]) {
		deleteEnvironmentVariable(env, name);
	}
	setEnvironmentVariable(env, "PI_SESSION_ID", session.sessionId);
	if (config.expose_pi_session_file) setEnvironmentVariable(env, "PI_SESSION_FILE", session.sessionFile);
	setEnvironmentVariable(env, "PI_PROVIDER", session.provider);
	setEnvironmentVariable(env, "PI_MODEL", session.model);
	setEnvironmentVariable(env, "PI_REASONING_LEVEL", session.reasoningLevel);
	return env;
}

function environmentKey(env: NodeJS.ProcessEnv, name: string): string {
	if (process.platform !== "win32") return name;
	return Object.keys(env).find((key) => key.toLowerCase() === name.toLowerCase()) ?? name;
}

function deleteEnvironmentVariable(env: NodeJS.ProcessEnv, name: string): void {
	if (process.platform !== "win32") {
		delete env[name];
		return;
	}
	for (const key of Object.keys(env)) {
		if (key.toLowerCase() === name.toLowerCase()) delete env[key];
	}
}

function setEnvironmentVariable(env: NodeJS.ProcessEnv, name: string, value: string | undefined): void {
	if (value !== undefined) env[environmentKey(env, name)] = value;
}

function samePath(left: string, right: string): boolean {
	return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}
