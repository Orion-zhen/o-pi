import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { openRemoteWorkspace } from "../../../../src/harness/workspace/remote/workspace.ts";
import { sshTarget } from "../../../helpers/sshd.ts";
import { useTempDir, useTestConfigs } from "../../../helpers/lifecycle.ts";
import { remoteTools } from "./tools.ts";

const host = useTempDir("opi-windows-ssh-");
useTestConfigs();

// 指向已配置非交互认证的测试主机。只在该机 /tmp 下创建本次测试的文件。
const target = process.env.OPI_TEST_WINDOWS_SSH_TARGET;
it.runIf(process.platform === "win32" && target)("原生 Windows OpenSSH 通过工作区入口读写远端文件", async () => {
	if (!target) throw new Error("Missing OPI_TEST_WINDOWS_SSH_TARGET");
	const ws = await openRemoteWorkspace(sshTarget(target));
	const file = `/tmp/opi-test-${randomUUID()}`;
	try {
		await using session = remoteTools(ws, host.path);
		try {
			const result = await session.run("write", { path: file, content: "中文\n" });
			expect(result.details).toMatchObject({ status: "written" });
			const chunks: Buffer[] = [];
			expect(await session.bash(`cat ${file}`, chunk => chunks.push(chunk))).toBe(0);
			expect(Buffer.concat(chunks).toString()).toBe("中文\n");
		} finally { await session.bash(`rm -f -- ${file}`, () => {}); }
	} finally { await ws.dispose(); }
}, 20000);
