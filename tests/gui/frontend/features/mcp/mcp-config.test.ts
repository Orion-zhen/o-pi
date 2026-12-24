import { isRecord } from "../../../../../src/harness/platform/record.ts";
import { DEFAULT_MCP_TIMEOUT_SECONDS } from "../../../../../src/harness/tools/mcp/types.ts";
import { expect, it } from "vitest";
import { parseMcpConfig } from "../../../../../src/harness/tools/mcp/editor.ts";
import { type McpServerDraft, analyzeMcpDraft, changeMcpTransport, copyMcpServer, createMcpDraft, createMcpServer, importMcpServers, mcpServerSummary, nextMcpName } from "../../../../../src/gui/frontend/features/mcp/mcp-draft.ts";
import { parseMcpCommand } from "../../../../../src/gui/frontend/features/mcp/mcp-command.ts";
import { analyzeMcpEditor, discardMcpEditor, mcpForm, readMcpSource, savedMcpSource } from "../../../../../src/gui/frontend/features/mcp/mcp-editor.ts";

function editable(server: McpServerDraft | undefined) {
	if (!server || "raw" in server) throw new Error("服务不是可编辑对象");
	return server;
}

function loadForm(content: string) {
	const saved = savedMcpSource(content);
	const editor = mcpForm(saved);
	if (editor.mode !== "form") throw new Error("表单未加载");
	return { saved, editor };
}

it("编辑、复制、删除服务保留凭据、未知字段与全局选项", () => {
	const original = {
		autoEnableCodemode: false, id: "global", extra: { untouched: true },
		mcpServers: {
			docs: { id: 2, authMode: "extension", type: "streamable-http", url: "https://user:secret@example.com/private?token=hidden", headers: { Authorization: "Bearer ${TOKEN}" }, oauth: { clientSecret: "!secret-helper", custom: 1 }, extra: [1, 2] },
			local: { command: "uvx", args: ["server", "path with spaces", ""], env: { TOKEN: "${LOCAL_TOKEN}" }, enabled: false },
		},
	};
	const content = JSON.stringify(original);
	const { saved, editor } = loadForm(content);
	const draft = editor.draft;
	const server = draft.servers[0];
	if (!server) throw new Error("服务未加载");
	expect(mcpServerSummary(server)).toBe("example.com");
	const copy = copyMcpServer(server, nextMcpName(draft, "docs-copy"));
	const changed = { ...editor, draft: { ...draft, servers: [{ ...server, name: "renamed" }, copy] } };
	const updated = parseMcpConfig(analyzeMcpEditor(changed, saved).write?.content ?? "");
	expect(updated).toEqual({ ...original, mcpServers: { renamed: original.mcpServers.docs, "docs-copy": original.mcpServers.docs } });
	const fromSource = mcpForm(readMcpSource(JSON.stringify({ ...original, autoEnableCodemode: true }), true));
	expect(analyzeMcpEditor(discardMcpEditor(saved, fromSource), saved).content).toBe(content);
});

it("请求超时改回默认值后保留原文，无需保存", () => {
	const content = '{ "mcpServers": { "one": { "command": "node" } } }';
	const { saved, editor } = loadForm(content);
	const server = editable(editor.draft.servers[0]);
	const timeout = DEFAULT_MCP_TIMEOUT_SECONDS + 1;
	const changed = { ...editor, draft: { ...editor.draft, servers: [{ ...server, config: { ...server.config, timeout } }] } };
	expect(analyzeMcpEditor(changed, saved).write?.value).toMatchObject({ mcpServers: { one: { timeout } } });
	const restored = { ...changed, draft: { ...changed.draft, servers: [{ ...server, config: { ...server.config, timeout: DEFAULT_MCP_TIMEOUT_SECONDS } }] } };
	expect(analyzeMcpEditor(restored, saved).content).toBe(content);
});

it("新增服务自动避开等价名称，手动改名冲突时表单与源码均阻止保存", () => {
	const draft = createMcpDraft(parseMcpConfig('{"mcpServers":{"new_server":{"command":"node"},"docs":{"command":"uvx"}}}'));
	const added = createMcpServer(nextMcpName(draft), { command: "node" });
	expect(added.name).toBe("new-server-2");
	draft.servers.push(added);
	expect(analyzeMcpDraft(draft).valid).toBe(true);
	added.name = "new-server";
	const { value, valid } = analyzeMcpDraft(draft);
	expect(valid).toBe(false);
	if (!value) throw new Error("等价名称不应阻止切换源码");
	const source = analyzeMcpEditor(readMcpSource(JSON.stringify(value), true), savedMcpSource("{}"));
	expect(source.errors).toContain("服务 new-server 与 new_server 名称冲突。");
	expect(source.write).toBeUndefined();
	added.name = "new_server";
	expect(analyzeMcpDraft(draft).value).toBeUndefined();
});

it("全局选项错误只阻止保存，源码修复后表单仍保留原文", () => {
	const saved = savedMcpSource("{}");
	const source = readMcpSource('{ "autoEnableCodemode": 1 }', true);
	const invalid = analyzeMcpEditor(mcpForm(source), saved);
	expect(invalid.errors).toEqual(["autoEnableCodemode 必须是布尔值。"]);
	expect(invalid.write).toBeUndefined();
	expect(invalid.content).toBe(source.content);
	const content = '{ "autoEnableCodemode": true }';
	const restored = mcpForm(readMcpSource(content, true));
	expect(analyzeMcpEditor(restored, saved).write?.content).toBe(content);
});

it("调整工具规则顺序需要保存，表单回写保留规则优先级", () => {
	const content = '{"mcpServers":{"tools":{"command":"node","exposure":"codemode-deferred","toolExposure":{"get_*":"deferred","*":"hidden","get_one":"direct"}}}}';
	const { saved, editor } = loadForm(content);
	const server = editable(editor.draft.servers[0]);
	if (!server.maps.toolExposure) throw new Error("规则未加载");
	const reordered = { ...server, maps: { ...server.maps, toolExposure: [...server.maps.toolExposure].reverse() } };
	const changed = { ...editor, draft: { ...editor.draft, servers: [reordered] } };
	const tools = parseMcpConfig(analyzeMcpEditor(changed, saved).write?.content ?? "").mcpServers?.tools;
	if (!isRecord(tools) || !isRecord(tools.toolExposure)) throw new Error("规则未保存");
	expect(Object.keys(tools.toolExposure)).toEqual(["get_one", "*", "get_*"]);
});

it("服务和工具规则的 codemode 别名等价，修改无关字段保留原始别名", () => {
	const alias = "codemode-deferred";
	const config = { command: "node", exposure: alias, toolExposure: { "*": alias } };
	const content = JSON.stringify({ mcpServers: { tools: config } });
	const { saved, editor } = loadForm(content);
	const update = (value: object) => analyzeMcpEditor({ ...editor, draft: createMcpDraft({ mcpServers: { tools: value } }) }, saved).content;
	expect(update({ command: "node", toolExposure: { "*": "codemode" } })).toBe(content);
	expect(parseMcpConfig(update({ ...config, enabled: false }) ?? "").mcpServers?.tools).toEqual({ ...config, enabled: false });
});

it("切换传输只清理不适用的连接字段", () => {
	const original = editable(createMcpServer("docs", { url: "https://example.com/mcp", auth: { provider: "provider" }, headers: { Authorization: "secret" }, oauth: { clientId: "id" }, enabled: false, timeout: 2.5, extra: true, toolExposure: { "*": "hidden" } }));
	original.config.protocol = "2026-07-28";
	const local = changeMcpTransport(original, false);
	local.config.command = "node";
	const saved = analyzeMcpDraft({ root: {}, servers: [local] });
	expect(saved.valid).toBe(true);
	expect(saved.value?.mcpServers.docs).toEqual({ type: "stdio", command: "node", enabled: false, protocol: "2026-07-28", timeout: 2.5, extra: true, toolExposure: { "*": "hidden" } });
	const stdio = createMcpServer("docs", { command: "node", args: ["server"], env: { SECRET: "token" }, cwd: ".", description: "docs" });
	const remote = changeMcpTransport(editable(stdio), true);
	expect(analyzeMcpDraft({ root: {}, servers: [remote] }).value?.mcpServers.docs).toEqual({ type: "http", url: "", description: "docs" });
});

it("导入支持整份配置与单个服务，不导入全局选项", () => {
	expect(importMcpServers('{"autoEnableCodemode":false,"mcpServers":{"one":{"command":"npx"},"two":{"url":"https://example.com/mcp"}}}').map(({ name }) => name)).toEqual(["one", "two"]);
	const servers = importMcpServers('{"command":"uvx","env":{"TOKEN":"${TOKEN}"}}');
	expect(analyzeMcpDraft({ root: {}, servers }).value).toEqual({ mcpServers: { "new-server": { command: "uvx", env: { TOKEN: "${TOKEN}" } } } });
	expect(() => importMcpServers('{"mcpServers":{}}')).toThrow("配置中没有服务");
});

it("单个服务损坏时不能保存，仍保留全部服务供修复", () => {
	const draft = createMcpDraft(parseMcpConfig('{"mcpServers":{"bad":false,"valid":{"command":"node"}}}'));
	const bad = draft.servers[0];
	if (!bad) throw new Error("服务未加载");
	expect(mcpServerSummary(bad)).toBe("配置需要修复");
	const { value, valid } = analyzeMcpDraft(draft);
	expect(valid).toBe(false);
	expect(value?.mcpServers).toEqual({ bad: false, valid: { command: "node" } });
});

it.each([
	[{ command: "", args: "server", env: { KEY: 1 } }, ["command", "args", "env"]],
	[{ command: "node", timeout: 0, toolExposure: { "*": "unknown" } }, ["timeout", "toolExposure"]],
	[{ type: "sse", url: "https://example.com", enabled: "yes" }, ["type", "enabled"]],
	[{ url: "https://example.com", headers: { Authorization: "one", authorization: "two" } }, ["headers"]],
	[{ url: "http://example.com", auth: { provider: "local" } }, ["url"]],
	[{ url: "https://example.com", auth: { provider: "" } }, ["auth.provider"]],
	[{ url: "https://example.com", oauth: { callbackPort: 65536 } }, ["oauth.callbackPort"]],
	[{ url: "https://example.com", oauth: { callbackPort: 8765, callbackUrl: "http://localhost:9000/callback" } }, ["oauth.callbackPort"]],
	[{ url: "https://example.com", oauth: { callbackUrl: "http://example.com/callback" } }, ["oauth.callbackUrl"]],
	[{ url: "https://example.com", oauth: { authServerMetadataUrl: "http://example.com/metadata" } }, ["oauth.authServerMetadataUrl"]],
	[{ url: "https://example.com", oauth: { clientRegistration: "cimd", clientId: "id" } }, ["oauth.clientRegistration"]],
	[{ url: "https://example.com", oauth: { clientRegistration: "cimd", callbackUrl: "http://localhost/other" } }, ["oauth.callbackUrl"]],
] as const)("导入预览和源码保存都指出需修复的字段 %j", (server, fields) => {
	const content = JSON.stringify({ mcpServers: { docs: server } });
	const [preview] = analyzeMcpDraft({ root: {}, servers: importMcpServers(content) }).servers;
	expect(preview?.issues.map(({ field }) => field)).toEqual(expect.arrayContaining([...fields]));
	const source = analyzeMcpEditor(readMcpSource(content, true), savedMcpSource("{}"));
	expect(source.write).toBeUndefined();
	for (const field of fields) expect(source.errors).toContainEqual(expect.stringContaining(`服务 docs / ${field}：`));
});

it("导入时保留回环服务认证、OAuth 配置和工具暴露别名", () => {
	const mcpServers = {
		local: { type: "streamable-http", url: "http://127.0.0.1/mcp", auth: { provider: "p" }, exposure: "codemode-deferred" },
		docs: { url: "https://example.com/mcp", oauth: {
			clientId: "id", clientSecret: "${SECRET}", callbackUrl: "http://localhost:8765/callback", callbackPort: 8765,
			scope: "read write", clientName: "client", clientRegistration: "dcr", authServerMetadataUrl: "https://example.com/metadata",
		} },
	};
	const servers = importMcpServers(JSON.stringify({ mcpServers }));
	const analysis = analyzeMcpDraft({ root: {}, servers });
	expect(analysis.valid).toBe(true);
	expect(analysis.value).toEqual({ mcpServers });
});

it("启动命令粘贴保留引号内空格和空参数，不执行 shell", () => {
	expect(parseMcpCommand('npx -y server "path with spaces" \'\' path\\ with\\ spaces')).toEqual({ command: "npx", args: ["-y", "server", "path with spaces", "", "path with spaces"] });
	expect(parseMcpCommand('node "a\\\"b" \'$literal\'')).toEqual({ command: "node", args: ['a"b', "$literal"] });
	for (const command of ["", "node | cat", "node > output", "node && other", "KEY=value node", "node $(cmd)", "node `cmd`", "node \"unclosed", "node\\", "node\nother"]) expect(() => parseMcpCommand(command)).toThrow();
});
