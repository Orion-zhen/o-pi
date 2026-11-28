import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { openSshWorkspace } from "../../../src/harness/ssh/workspace.ts";
import { parseSshTarget } from "../../../src/harness/ssh/target.ts";

// 指向已配置非交互认证的测试主机。只在该机 /tmp 下创建本次测试的文件。
const target = process.env.OPI_TEST_WINDOWS_SSH_TARGET;
it.runIf(process.platform === "win32" && target)("原生 Windows OpenSSH 通过工作区入口连接 Linux", async () => {
	if (!target) throw new Error("Missing OPI_TEST_WINDOWS_SSH_TARGET");
	const ws = await openSshWorkspace(parseSshTarget(target));
	const file = `/tmp/opi-test-${randomUUID()}`;
	try {
		await ws.native.atomicReplace(file, Buffer.from("中文\n"), { beforeCommit: async () => {} });
		const chunks: Buffer[] = [];
		expect(await ws.bash.exec(`cat ${file}`, b => chunks.push(b))).toEqual({ exitCode: 0 });
		expect(Buffer.concat(chunks).toString()).toBe("中文\n");
	} finally { try { await ws.bash.exec(`rm -f -- ${file}`, () => {}); } finally { await ws.dispose(); } }
}, 20000);
