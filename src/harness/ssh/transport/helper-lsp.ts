import { spawn } from "node:child_process";
import { connect } from "node:net";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { resolve } from "node:path/posix";
import type { LspTransport } from "../../lsp/types.ts";
import { loginPath } from "./helper-environment.ts";
import { jobs, stopProcessGroup } from "./helper-jobs.ts";

export async function findLspExecutable(command: string, cwd: string): Promise<string | null> {
	for (const dir of command.includes("/") ? [""] : loginPath) {
		const file = resolve(cwd, dir, command);
		try {
			await access(file, constants.X_OK);
			if ((await stat(file)).isFile()) return file;
		} catch (error) {
			if (!(error instanceof Error && "code" in error && ["ENOENT", "EACCES", "ENOTDIR"].includes(String(error.code)))) throw error;
		}
	}
	return null;
}

export async function feedLsp(id: number, bytes: string | null) {
	const input = jobs.get(id)?.input;
	if (!input) throw new Error("Language server is closed");
	if (bytes === null) { input.end(); return; }
	await new Promise<void>((resolve, reject) => input.write(Buffer.from(bytes, "base64"), err => err ? reject(err) : resolve()));
}

/** 每个语言服务器在当前 SSH 连接内独享双向字节流。 */
export async function serveLsp(id: number, config: LspTransport, cwd: string, data: (b: Buffer) => Promise<void>) {
	if (config.type === "tcp") {
		const socket = connect({ host: config.host, port: config.port, noDelay: true });
		jobs.set(id, { input: socket, stop: () => socket.destroy() });
		try { for await (const bytes of socket) await data(bytes); }
		finally { socket.destroy(); jobs.delete(id); }
		return;
	}
	const child = spawn(config.command, config.args, { cwd, stdio: "pipe", detached: true });
	let stderr = "";
	child.stderr.on("data", b => { stderr = (stderr + b.toString()).slice(-1024); });
	child.stdin.on("error", () => {}); // 写入失败由 feedLsp 的回调报告。
	jobs.set(id, { input: child.stdin, stop: () => stopProcessGroup(child) });
	const closed = new Promise<void>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", code => code === 0 ? resolve() : reject(new Error(`Language server exited ${code}: ${stderr}`)));
	});
	try { await Promise.all([closed, (async () => { for await (const bytes of child.stdout) await data(bytes); })()]); }
	finally { stopProcessGroup(child); jobs.delete(id); }
}
