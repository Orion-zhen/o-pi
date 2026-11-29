import { Check } from "typebox/value";
import type { ModelShellRequest, RemoteShellEnvironment, RemoteShellSettings } from "../../../remote-worker/protocol.ts";
import { shellResultSchema } from "../../shell-tools/output-schema.ts";
import type { ExecuteShellRuntime } from "../../shell-tools/types.ts";
import { isOrdinaryVariable } from "../../approval/request/bash/startup.ts";
import type { ShellName } from "../../shell-runtime/platform.ts";
import type path from "node:path";
import type { SshSession } from "./session.ts";
import { readRemoteAbsolutePath } from "./path.ts";

function startupNames(shell: ShellName, sources: readonly string[]): string[] {
	const names = new Set(shell === "powershell" ? [] : ["BASH_ENV", "ENV", "BASHOPTS", "SHELLOPTS", "HOME", "CDPATH", "PATH"]);
	for (const source of new Set(sources)) {
		for (const [name] of source.matchAll(/[a-zA-Z_][a-zA-Z_0-9]*/gu)) if (shell === "powershell" || isOrdinaryVariable(name)) names.add(name);
	}
	return [...names];
}

function decodeEnvironment(bytes: Buffer): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = Object.create(null);
	const entries = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes).split("\0");
	if (entries.pop() !== "") throw new Error("Incomplete remote shell environment");
	for (const entry of entries) {
		const equals = entry.indexOf("=");
		if (equals <= 0) throw new Error("Invalid remote shell environment");
		env[entry.slice(0, equals)] = entry.slice(equals + 1);
	}
	return env;
}

export function sshShell(session: SshSession, paths: typeof path) {
	return {
		async runModelShell(call: Omit<ModelShellRequest, "live">, { signal, onUpdate }: ExecuteShellRuntime) {
			// 模型摘要和结构化正文各自最多 1 MiB，另留出 JSON 转义与元数据空间。
			const { bytes } = await session.collect(["model-shell", { ...call, live: !!onUpdate }],
				16 * 1024 * 1024, signal, onUpdate && (preview => onUpdate(preview.toString())));
			const result: unknown = JSON.parse(bytes.toString());
			if (!Check(shellResultSchema, result)) throw new Error("Invalid remote shell result");
			return result;
		},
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
		async prepareEnvironment(shell: ShellName, cwd: string, venvPaths: string[], settings: RemoteShellSettings, sources: readonly string[], signal?: AbortSignal) {
			const { value: root, bytes } = await session.collect(["shell-environment", startupNames(shell, sources), cwd, venvPaths, settings], Infinity, signal);
			signal?.throwIfAborted();
			const environment: RemoteShellEnvironment = root === null ? settings : { ...settings, virtualEnv: readRemoteAbsolutePath(root, paths) };
			return { env: decodeEnvironment(bytes), environment };
		},
	};
}
