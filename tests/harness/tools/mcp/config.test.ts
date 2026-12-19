import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { useTempDir } from "../../../helpers/lifecycle.ts";
import { loadMcpConfig } from "../../../../src/harness/tools/mcp/config.ts";
import { validateMcpServer } from "../../../../src/harness/tools/mcp/editor.ts";
import { validateMcpServerConfig } from "../../../../src/harness/tools/mcp/validate.ts";

it.each([
	{ url: "https://example.com", auth: { provider: "account" } },
	{ url: "http://[::1]", auth: { provider: "account" } },
	{ url: "https://example.com", oauth: { callbackUrl: "http://[::1]/callback", authServerMetadataUrl: "http://localhost/metadata" } },
	{ url: "https://example.com", oauth: { clientRegistration: "cimd" } },
	{ url: "https://example.com", oauth: { clientRegistration: "cimd", callbackUrl: "http://127.0.0.1:8080/callback" } },
])("MCP 表单与加载器接受相同的认证地址 %j", (server) => {
	expect(validateMcpServer("docs", server)).toEqual([]);
	expect(validateMcpServerConfig("docs", server)).toEqual({ kind: "http", config: server });
});

it.each(["http://[::1]/callback", "http://localhost/other"])("MCP 表单列出所有地址错误，加载器优先报告 CIMD 回调错误 %s", (callbackUrl) => {
	const base = { url: "http://example.com", auth: { provider: "account" } };
	const server = { ...base, oauth: { clientRegistration: "cimd", callbackUrl } };
	expect(validateMcpServer("docs", server)).toEqual([
		{ field: "url", message: "发送提供商凭据需要 HTTPS，本机回环地址除外。" },
		{ field: "oauth.callbackUrl", message: "CIMD 回调需使用 localhost 或 127.0.0.1，路径为 /callback。" },
	]);
	expect(validateMcpServerConfig("docs", server)).toBe('server "docs": oauth.clientRegistration "cimd" requires oauth.callbackUrl on localhost or 127.0.0.1 with path /callback');
	expect(validateMcpServerConfig("docs", base)).toBe('server "docs": auth requires an https URL, or http on localhost, 127.0.0.1, or [::1]');
});

const temp = useTempDir("opi-mcp-config-");

it("项目覆盖工具暴露时保留全局 HTTP 认证，项目自定义地址不能借用提供方凭据", async () => {
	const cwd = temp.path;
	const global = { url: "https://docs.example/mcp", auth: { provider: "account" } };
	const project = {
		docs: { exposure: "direct" },
		other: { ...global, command: "ignored", url: "https://other.example/mcp" },
	};
	await mkdir(join(cwd, ".pi"));
	await writeFile(join(cwd, "mcp.json"), JSON.stringify({ mcpServers: { docs: global } }));
	await writeFile(join(cwd, ".pi/mcp.json"), JSON.stringify({ mcpServers: project }));
	const { servers, errors } = loadMcpConfig({ agentDir: cwd, cwd, projectTrusted: true });
	expect(errors).toEqual([expect.stringContaining('server "other": auth is only allowed in the global mcp.json')]);
	expect(servers).toEqual([{ name: "docs", kind: "http", scope: "global", config: { ...global, exposure: "direct" } }]);
});
