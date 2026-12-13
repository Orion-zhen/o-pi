import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promises as fs } from "node:fs";
import os from "node:os";
import { installationRoot, packaging } from "../../../platform/installation.ts";
import path from "node:path";
import type { ShellExecutionResult } from "../types.ts";

export type Askpass = (retry: boolean, signal: AbortSignal) => Promise<string | undefined>;

export async function withAskpass(ask: Askpass, signal: AbortSignal | undefined, run: (env: NodeJS.ProcessEnv) => Promise<ShellExecutionResult>) {
	// sudo 在 Bun 进程外执行助手，不能使用二进制内的虚拟路径。
	const source = path.join(installationRoot(), "assets/sudo-askpass.sh");
	await using directory = packaging === "binary"
		? await fs.mkdtempDisposable(path.join(os.tmpdir(), "opi-askpass-")) : undefined;
	const helper = directory ? path.join(directory.path, "sudo-askpass") : source;
	if (directory) await fs.writeFile(helper, await fs.readFile(source), { mode: 0o700 });
	const key = randomBytes(32).toString("hex");
	const lifetime = new AbortController();
	let pending = false;
	let retry = false;
	// 此端口只供本次 sudo 的助手回调，不属于 WebUI 的监听地址或部署配置。
	const server = createServer(async function handleRequest(request, response) {
		if (request.headers.authorization !== key || pending || lifetime.signal.aborted) {
			response.writeHead(403).end();
			return;
		}
		pending = true;
		const closed = new AbortController();
		response.once("close", () => closed.abort());
		const requestSignal = AbortSignal.any([lifetime.signal, closed.signal, ...(signal ? [signal] : [])]);
		try {
			const value = await ask(retry, requestSignal);
			if (value === undefined || requestSignal.aborted) {
				lifetime.abort();
				response.writeHead(403).end();
				return;
			}
			retry = true;
			response.end(`${value}\n`);
		} catch {
			response.writeHead(500).end();
		} finally {
			pending = false;
		}
	});
	const ready = once(server, "listening");
	server.listen(0, "127.0.0.1");
	await ready;
	try {
		const { port } = server.address() as AddressInfo;
		return await run({
			SUDO_ASKPASS: helper, OPI_ASKPASS_RUNTIME: process.execPath,
			OPI_ASKPASS_PORT: String(port), OPI_ASKPASS_KEY: key,
		});
	} finally {
		lifetime.abort();
		const closed = new Promise<void>((resolve) => server.close(() => resolve()));
		server.closeAllConnections();
		await closed;
	}
}
