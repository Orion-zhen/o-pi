import { Check } from "typebox/value";
import type { RemoteShellEnvironment, RemoteShellSettings } from "../protocol.ts";
import { shellResultSchema } from "../../../tools/shell/output/schema.ts";
import type { ShellWorkspace } from "../../../tools/shell/prepare.ts";
import { isOrdinaryVariable } from "../../../tools/approval/request/bash/startup.ts";
import type { ShellName } from "../../../tools/shell/runtime/platform.ts";
import type path from "node:path";
import type { RemoteSession } from "./session.ts";
import { readRemoteAbsolutePath } from "./path.ts";

function startupNames(shell: ShellName, sources: readonly string[]): string[] {
	const names = new Set(shell === "powershell" ? [] : ["BASH_ENV", "ENV", "BASHOPTS", "SHELLOPTS", "HOME", "CDPATH", "PATH"]);
	for (const source of new Set(sources)) {
		for (const [name] of source.matchAll(/[a-zA-Z_][a-zA-Z_0-9]*/gu)) if (shell === "powershell" || isOrdinaryVariable(name)) names.add(name);
	}
	return [...names];
}

function decodeEnvironment(bytes: Buffer): NodeJS.ProcessEnv {
	const values: unknown = JSON.parse(bytes.toString());
	if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("Invalid remote shell environment");
	const env: NodeJS.ProcessEnv = Object.create(null);
	for (const [name, value] of Object.entries(values)) {
		if (typeof value !== "string") throw new Error("Invalid remote shell environment");
		env[name] = value;
	}
	return env;
}

export function remoteShell(session: RemoteSession, paths: typeof path) {
	const prepare: ShellWorkspace["prepare"] = async ({ shell, command, source, cwd, config, session: metadata, signal, timeout }) => {
		const settings: RemoteShellSettings = { inherit: config.environment.inherit, removeNames: config.environment.remove_name_regex.map(rule => rule.source), session: metadata };
		const { value: root, bytes } = await session.collect(["shell-environment", startupNames(shell, [source, command]), cwd, config.python_venv_paths, settings], Infinity, signal);
		signal?.throwIfAborted();
		const environment: RemoteShellEnvironment = root === null ? settings : { ...settings, virtualEnv: readRemoteAbsolutePath(root, paths) };
		return { env: decodeEnvironment(bytes), async run({ signal, onUpdate }) {
			// 模型摘要和结构化正文各自最多 1 MiB，另留出 JSON 转义与元数据空间。
			const { bytes } = await session.collect(["model-shell", { shell, command, cwd, timeout, limits: config.limits, environment, live: !!onUpdate }],
				16 * 1024 * 1024, signal, onUpdate && (preview => onUpdate(preview.toString())));
			const result: unknown = JSON.parse(bytes.toString());
			if (!Check(shellResultSchema, result)) throw new Error("Invalid remote shell result");
			return result;
		} };
	};
	return {
		prepare,
		async execBash(command: string, onData: (bytes: Buffer) => void, signal?: AbortSignal) {
			const exitCode = await session.request(["bash", command], onData, signal);
			signal?.throwIfAborted();
			if (typeof exitCode !== "number" || !Number.isInteger(exitCode)) throw new Error("Missing remote exit status");
			return { exitCode };
		},
		async readEnvironment(names: readonly string[], signal?: AbortSignal) {
			const { bytes } = await session.collect(["environment", names], Infinity, signal);
			signal?.throwIfAborted();
			return decodeEnvironment(bytes);
		},
	};
}
