import type { RemoteShellEnvironment, RemoteShellSettings } from "./protocol.ts";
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

async function exec(
	session: SshSession, program: "bash" | "git", args: string[], cwd: string,
	onData: (bytes: Buffer) => void, signal?: AbortSignal,
) {
	const code = await session.request(["exec", program, args, cwd], onData, signal);
	signal?.throwIfAborted();
	if (typeof code !== "number" || !Number.isInteger(code)) throw new Error("Missing remote exit status");
	return code;
}

export function sshBash(session: SshSession, root: string) {
	return {
		async exec(command: string, onData: (bytes: Buffer) => void, signal?: AbortSignal) {
			const args = ["--norc", "-c", `exec 2>&1; ${command}`];
			return { exitCode: await exec(session, "bash", args, root, onData, signal) };
		},
		async readEnvironment(names: readonly string[], signal?: AbortSignal) {
			const chunks: Buffer[] = [];
			await session.request(["environment", names], b => chunks.push(b), signal);
			signal?.throwIfAborted();
			return decodeBashEnvironment(Buffer.concat(chunks));
		},
		async prepareEnvironment(cwd: string, venvPaths: string[], settings: RemoteShellSettings, sources: readonly string[], signal?: AbortSignal) {
			const chunks: Buffer[] = [];
			const root = await session.request(["bash-environment", startupNames(sources), cwd, venvPaths, settings], chunk => chunks.push(chunk), signal);
			signal?.throwIfAborted();
			if (root !== null && (typeof root !== "string" || !posix.isAbsolute(root))) throw new Error("Invalid remote virtual environment");
			const environment: RemoteShellEnvironment = { ...settings, ...(root && { virtualEnv: root }) };
			return { env: decodeBashEnvironment(Buffer.concat(chunks)), environment };
		},
	};
}

export async function sshGit(session: SshSession, cwd: string, args: string[], signal?: AbortSignal) {
	const limit = new AbortController();
	const chunks: Buffer[] = [];
	let size = 0;
	const code = await exec(session, "git", args, cwd, bytes => {
		size += bytes.length;
		if (size <= 20 * 1024 * 1024) chunks.push(bytes);
		else limit.abort(new Error("Remote git output too large"));
	}, signal ? AbortSignal.any([signal, limit.signal]) : limit.signal);
	if (code !== 0) throw new Error(`Remote git exited with ${code}`);
	return Buffer.concat(chunks);
}
