import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createDefaultTransport, McpOAuthCredentialStore, McpServerConnection, McpServerLog } from "../../../../src/harness/tools/mcp/client/connection.ts";
import { loadMcpConfig } from "../../../../src/harness/tools/mcp/config.ts";
import type { LocalMcpServerEntry } from "../../../../src/harness/tools/mcp/types.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";
import { writeMcpFixture } from "../../../helpers/mcp-fixture.ts";

const temp = useTempDir("opi-mcp-connection-");
preserveEnv("PI_CODING_AGENT_DIR");

function connect(entry: LocalMcpServerEntry) {
	const cwd = temp.path;
	process.env.PI_CODING_AGENT_DIR = cwd;
	return new McpServerConnection({
		entry, cwd, createTransport: createDefaultTransport,
		credentials: new McpOAuthCredentialStore(), log: new McpServerLog(join(cwd, "mcp.log")),
		async providerToken() { throw new Error("不应读取提供方凭据"); }, onTools() {}, onChange() {},
	});
}

it("显式 stdio 含 url 时，项目覆盖后仍启动程序，不解析 HTTP 地址或凭据", async () => {
	const cwd = temp.path;
	const fixture = {
		type: "stdio", command: process.execPath, args: [await writeMcpFixture(cwd)],
		url: "ignored", headers: { "X-Token": "${UNUSED_HTTP_TOKEN}" }, extra: "keep",
	};
	await writeFile(join(cwd, "mcp.json"), JSON.stringify({ mcpServers: { fixture } }));
	await mkdir(join(cwd, ".pi"));
	await writeFile(join(cwd, ".pi/mcp.json"), JSON.stringify({ mcpServers: { fixture: { exposure: "direct" } } }));
	const { servers: [entry], errors } = loadMcpConfig({ agentDir: cwd, cwd, projectTrusted: true });
	expect(errors).toEqual([]);
	if (!entry) throw new Error("服务未加载");
	const connection = connect(entry);
	try {
		await expect(connection.callTool("probe", {}, {})).resolves.toMatchObject({ content: [{ text: "MCP_RESULT_probe" }] });
		expect(connection.oauthUrl).toBeUndefined();
		expect(entry).toEqual({ name: "fixture", kind: "stdio", scope: "global", config: { ...fixture, exposure: "direct" } });
	} finally { await connection.close(); }
});

it("工具调用、资源列表和读取共用连接配置的超时，取消单独生效", async () => {
	const holdRefresh = { entered: join(temp.path, "entered"), release: join(temp.path, "release") };
	const script = await writeMcpFixture(temp.path, { resources: true, holdRefresh });
	const connection = connect({
		name: "fixture", kind: "stdio", scope: "global",
		config: { command: process.execPath, args: [script], timeout: 2.5 },
	});
	try {
		await connection.getClient();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const pending = Promise.allSettled([
			connection.callTool("refresh", {}, {}),
			connection.allResources({}),
			connection.readResource("fixture://document", {}),
		]);
		await expect(connection.resourceTemplatesPage(undefined, { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
		await vi.advanceTimersByTimeAsync(2500);
		const timeout = { status: "rejected", reason: { name: "McpTimeoutError", timeoutMs: 2500 } };
		expect(await pending).toMatchObject([timeout, timeout, timeout]);
	} finally {
		vi.useRealTimers();
		await Promise.all([writeFile(holdRefresh.release, ""), connection.close()]);
	}
});
