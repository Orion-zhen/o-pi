import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import path from "node:path";

import type { HostServices } from "../../../platform/process/host-services.ts";
import { skipNativeIoError } from "../../../workspace/filesystem/kernel/native-error.ts";
import type { ShellToolsConfig } from "./config.ts";
import type { ShellName } from "./platform.ts";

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

export function environmentNameKey(paths: typeof path) {
	return (name: string) => paths.sep === "\\" ? name.toLowerCase() : name;
}

export const comparisonKey = environmentNameKey(path);

function environmentKey(env: NodeJS.ProcessEnv, name: string) {
	if (!windows) return name;
	const key = comparisonKey(name);
	return Object.keys(env).find(candidate => comparisonKey(candidate) === key) ?? name;
}

function isRemoved(name: string, rules: readonly RegExp[]) {
	return rules.some(rule => rule.test(name));
}

function virtualEnvironmentBin(root: string): string {
	return path.join(root, windows ? "Scripts" : "bin");
}

export function buildExecutionEnvironment(
	shell: ShellName, session: ShellSessionMetadata, config: ShellToolsConfig["environment"], virtualEnv: string | undefined, managedBin?: string,
): NodeJS.ProcessEnv {
	// 值缺失的托管变量也不从宿主继承。
	const overrides: NodeJS.ProcessEnv = {
		PI_SESSION_ID: session.sessionId,
		PI_SESSION_FILE: config.expose_pi_session_file ? session.sessionFile : undefined,
		PI_PROVIDER: session.provider,
		PI_MODEL: session.model,
		PI_REASONING_LEVEL: session.reasoningLevel,
	};
	const env = shellEnvironment(config, overrides, virtualEnv, managedBin);
	if (shell === "powershell") env[environmentKey(env, "POWERSHELL_TELEMETRY_OPTOUT")] ??= "1";
	return env;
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
			if (managed.has(comparisonKey(name)) || isRemoved(name, config.remove_name_regex)) continue;
			env[name] = value;
		}
	}
	for (const [name, value] of Object.entries(overrides)) {
		if (value !== undefined) env[name] = value;
	}

	if (!managedBin && virtualEnv === undefined) return env;
	const pathKey = environmentKey(env, "PATH");
	const inherited = env[pathKey];
	const prefix: string[] = [];
	if (virtualEnv !== undefined) prefix.push(virtualEnvironmentBin(virtualEnv));
	if (managedBin && !inherited?.split(path.delimiter).some(entry => comparisonKey(entry) === comparisonKey(managedBin))) prefix.push(managedBin);
	if (prefix.length) env[pathKey] = [...prefix, inherited].filter(Boolean).join(path.delimiter);
	return env;
}

function proxyNames(name: string) {
	return windows ? [name] : [name, name.toLowerCase()];
}

export async function applySystemProxy(
	env: NodeJS.ProcessEnv, rules: readonly RegExp[], resolveProxy: HostServices["resolveProxy"], signal?: AbortSignal,
) {
	const windowsKeys = windows ? new Set(Object.keys(env).map(comparisonKey)) : undefined;
	const has = (name: string) => windowsKeys ? windowsKeys.has(comparisonKey(name)) : Object.hasOwn(env, name);
	if (proxyNames("ALL_PROXY").some(has)) return;

	function writableNames(name: string) {
		const names = proxyNames(name);
		return names.some(key => has(key) || isRemoved(key, rules)) ? [] : names;
	}

	// Shell 启动前不知道目标地址，只查询代表性 URL 的代理路由，不发送请求。
	const httpNames = writableNames("HTTP_PROXY");
	const httpsNames = writableNames("HTTPS_PROXY");
	const [http, https] = await Promise.all([
		httpNames.length ? resolveProxy("http://example.com/", signal) : undefined,
		httpsNames.length ? resolveProxy("https://example.com/", signal) : undefined,
	]);
	if (!http && !https) return;

	if (http) for (const name of httpNames) env[name] = http;
	if (https) for (const name of httpsNames) env[name] = https;
	for (const name of writableNames("NO_PROXY")) env[name] = "localhost,127.0.0.1,::1";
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
