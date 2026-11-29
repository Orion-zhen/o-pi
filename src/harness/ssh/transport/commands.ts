import { Check } from "typebox/value";
import type { ModelShellRequest, RemoteShellEnvironment, RemoteShellSettings } from "../../../remote-worker/protocol.ts";
import { shellResultSchema } from "../../shell-tools/output-schema.ts";
import type { ExecuteShellRuntime } from "../../shell-tools/types.ts";
import { isOrdinaryVariable } from "../../approval/request/bash/startup.ts";
import { posix } from "node:path";
import type { SshSession } from "./session.ts";

function startupNames(sources: readonly string[]): string[] {
	const names = new Set(["BASH_ENV", "ENV", "BASHOPTS", "SHELLOPTS", "HOME", "CDPATH", "PATH"]);
	for (const source of new Set(sources)) {
		for (const [name] of source.matchAll(/[a-zA-Z_][a-zA-Z_0-9]*/gu)) if (isOrdinaryVariable(name)) names.add(name);
	}
	return [...names];
}

function decodeBashEnvironment(bytes: Buffer): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = Object.create(null);
	const entries = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes).split("\0");
	if (entries.pop() !== "") throw new Error("Incomplete remote Bash environment");
	for (const entry of entries) {
		const equals = entry.indexOf("=");
		if (equals <= 0) throw new Error("Invalid remote Bash environment");
		env[entry.slice(0, equals)] = entry.slice(equals + 1);
	}
	return env;
}

export function sshBash(session: SshSession) {
	return {
		async runModelShell(call: Omit<ModelShellRequest, "live">, { signal, onUpdate }: ExecuteShellRuntime) {
			// 模型摘要和结构化正文各自最多 1 MiB，另留出 JSON 转义与元数据空间。
			const { bytes } = await session.collect(["model-shell", { ...call, live: !!onUpdate }],
				16 * 1024 * 1024, signal, onUpdate && (preview => onUpdate(preview.toString())));
			const result: unknown = JSON.parse(bytes.toString());
			if (!Check(shellResultSchema, result)) throw new Error("Invalid remote shell result");
			return result;
		},
		async exec(command: string, onData: (bytes: Buffer) => void, signal?: AbortSignal) {
			const exitCode = await session.request(["bash", command], onData, signal);
			signal?.throwIfAborted();
			if (typeof exitCode !== "number" || !Number.isInteger(exitCode)) throw new Error("Missing remote exit status");
			return { exitCode };
		},
		async readEnvironment(names: readonly string[], signal?: AbortSignal) {
			const { bytes } = await session.collect(["environment", names], Infinity, signal);
			signal?.throwIfAborted();
			return decodeBashEnvironment(bytes);
		},
		async prepareEnvironment(cwd: string, venvPaths: string[], settings: RemoteShellSettings, sources: readonly string[], signal?: AbortSignal) {
			const { value: root, bytes } = await session.collect(["bash-environment", startupNames(sources), cwd, venvPaths, settings], Infinity, signal);
			signal?.throwIfAborted();
			if (root !== null && (typeof root !== "string" || !posix.isAbsolute(root))) throw new Error("Invalid remote virtual environment");
			const environment: RemoteShellEnvironment = { ...settings, ...(root && { virtualEnv: root }) };
			return { env: decodeBashEnvironment(bytes), environment };
		},
	};
}
