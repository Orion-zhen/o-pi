import { expect, it } from "vitest";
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
	expect(validateMcpServerConfig("docs", server)).toEqual(server);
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
