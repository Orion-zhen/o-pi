import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { userInfo } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { remoteLocation } from "../../src/harness/remote-workspaces/connections/target.ts";

export function sshTarget(input: string) {
	const target = remoteLocation("ssh://" + input);
	if (!target) throw new Error("无效 SSH 工作区");
	return target;
}

const exec = promisify(execFile);

export async function startTestSshd({ restrictPath = false } = {}) {
	const dir = await mkdtemp(path.join(userInfo().homedir, ".opi-test-sshd-"));
	const root = path.join(dir, "远程 'repo");
	const client = path.join(dir, "client");
	const originalPath = process.env.PATH;
	let stop: (() => Promise<void>) | undefined;
	async function dispose() {
		if (originalPath === undefined) delete process.env.PATH;
		else process.env.PATH = originalPath;
		try { await stop?.(); }
		finally { await rm(dir, { recursive: true, force: true }); }
	}
	try {
		await mkdir(root);
		await Promise.all(["user", "host"].map(name => exec("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path.join(dir, name)])));
		const socket = createServer();
		socket.listen(0, "127.0.0.1"); await once(socket, "listening");
		const { port } = socket.address() as AddressInfo;
		socket.close(); await once(socket, "close");
		await writeFile(`${dir}/known`, `[127.0.0.1]:${port} ${await readFile(`${dir}/host.pub`, "utf8")}`);
		// 登录 shell 可能重写 PATH，在它启动后再限定测试命令能使用的程序。
		await mkdir(path.join(dir, "bin"));
		await symlink(fileURLToPath(new URL("../../dist/remote-worker/opi-remote-worker", import.meta.url)), path.join(dir, "bin/opi-remote-worker"));
		const restrict = `ForceCommand /usr/bin/env PATH="$HOME/bin${restrictPath ? "" : ":$PATH"}" /bin/sh -c "$SSH_ORIGINAL_COMMAND"\n`;
		await writeFile(`${dir}/sshd`, `ListenAddress 127.0.0.1\nPort ${port}\nHostKey ${dir}/host\nPidFile ${dir}/pid\nAuthorizedKeysFile ${dir}/user.pub\nAuthenticationMethods publickey\nPasswordAuthentication no\nUsePAM no\nAcceptEnv OPI_TEST_* BASH_ENV LANG TMPDIR\nSetEnv HOME=${dir}\nDisableForwarding yes\n${restrict}`);
		await mkdir(client);
		await writeFile(`${client}/ssh`, '#!/bin/sh\nexec "$(command -p -v ssh)" -F "${0%/*}/config" "$@"\n', { mode: 0o700 });
		await writeFile(`${client}/config`, `Host fixture fixture-*\n HostName 127.0.0.1\n Port ${port}\n IdentityFile ${dir}/user\n IdentitiesOnly yes\n UserKnownHostsFile ${dir}/known\n`);
		const { stdout } = await exec("which", ["sshd"]);
		const server = spawn(stdout.trim(), ["-D", "-e", "-f", `${dir}/sshd`], { stdio: ["ignore", "ignore", "pipe"] });
		const closed = once(server, "close");
		stop = async () => { server.kill(); await closed; };
		await new Promise<void>((resolve, reject) => {
			server.stderr.on("data", (bytes: Buffer) => { if (bytes.toString().includes("Server listening")) resolve(); });
			void closed.then(() => reject(new Error("sshd stopped")), reject);
		});
		process.env.PATH = `${client}:${originalPath}`;
		return { dir, root, clientConfig: `${client}/config`, dispose };
	} catch (error) {
		await dispose();
		throw error;
	}
}
