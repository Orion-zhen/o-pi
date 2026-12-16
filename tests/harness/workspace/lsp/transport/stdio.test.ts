import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { configuredManager, prepareSymbolSearch, useTransportFixture } from "./fixtures.ts";

const transport = useTransportFixture();
async function start(mode: "stderr-crash" | "stubborn") {
	const server = fileURLToPath(new URL("../fixtures/stdio-server.mjs", import.meta.url));
	const metadata = path.join(transport.configDir, "server.pid");
	const manager = await configuredManager(transport, { startup_timeout_seconds: 3, request_timeout_seconds: 1, servers: { stdio: {
		command: [process.execPath, server, mode, metadata], languages: { typescript: "*.ts" },
	} } });
	return { manager, metadata };
}

it("stdio 服务崩溃时搜索降级，状态保留 stderr 末尾的错误", async () => {
	const { manager } = await start("stderr-crash");
	const search = await prepareSymbolSearch(manager, transport.workspace);
	expect(await search()).toMatchObject({ status: "success", analysis: [{ symbols: "unavailable" }] });
	const { servers } = await manager.status(transport.workspace);
	expect(servers).toMatchObject([{ status: "crashed", last_error: expect.stringContaining("STDERR_TAIL_MARKER") }]);
	expect(servers[0]?.last_error?.length).toBeLessThanOrEqual(1024);
});

it("reload 回收不响应退出通知的语言服务器", async ({ signal }) => {
	const { manager, metadata } = await start("stubborn");
	await manager.prepareCodeAnalysis({ signal, root: transport.workspace, paths: ["a.ts"] });
	const pid = Number(await readFile(metadata, "utf8"));
	expect(() => process.kill(pid, 0)).not.toThrow();
	await manager.reload();
	expect(() => process.kill(pid, 0)).toThrow();
});
