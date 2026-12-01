import { loadLspConfigResult } from "../../../src/harness/lsp/config/loader.ts";
import { fileConfig } from "../../helpers/file-config.ts";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { openRemoteWorkspace } from "../../../src/harness/remote-workspaces/workspace.ts";
import { parseSshTarget } from "../../../src/harness/remote-workspaces/connections/ssh/address.ts";

// 指向已配置非交互认证的测试主机。只在该机 /tmp 下创建本次测试的文件。
const target = process.env.OPI_TEST_WINDOWS_SSH_TARGET;
it.runIf(process.platform === "win32" && target)("原生 Windows OpenSSH 通过工作区入口读写远端文件", async () => {
	if (!target) throw new Error("Missing OPI_TEST_WINDOWS_SSH_TARGET");
	const ws = await openRemoteWorkspace(parseSshTarget(target));
	const file = `/tmp/opi-test-${randomUUID()}`;
	const files = ws.fileTools(() => loadLspConfigResult(ws.configProject));
	try {
		const result = await files.execute(["write", { path: file, content: "中文\n" }], {
			sessionId: "windows", pathAccess: { mounts: [], managedSchemes: [] }, config: await fileConfig(),
		});
		expect(result).toMatchObject({ status: "written" });
		const chunks: Buffer[] = [];
		expect(await ws.shell.execBash(`cat ${file}`, b => chunks.push(b))).toEqual({ exitCode: 0 });
		expect(Buffer.concat(chunks).toString()).toBe("中文\n");
	} finally { try { await files.dispose(); await ws.shell.execBash(`rm -f -- ${file}`, () => {}); } finally { await ws.dispose(); } }
}, 20000);
