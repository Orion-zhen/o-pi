import { isRecord } from "../../../../../src/harness/platform/record.ts";
import { DEFAULT_MCP_TIMEOUT_SECONDS } from "../../../../../src/harness/tools/mcp/types.ts";
import { expect, it } from "vitest";
import { parseMcpConfig, validateMcpConfig } from "../../../../../src/harness/runtime/presentation/config/mcp-validation.ts";
import { type McpServerDraft, changeMcpTransport, copyMcpServer, createMcpDraft, createMcpServer, importMcpServers, mcpDraftIssues, mcpId, mcpServerSummary, nextMcpName, mcpDraftValue } from "../../../../../src/gui/frontend/features/mcp/mcp-draft.ts";
import { parseMcpCommand } from "../../../../../src/gui/frontend/features/mcp/mcp-command.ts";
import { discardMcpEditor, mcpEditorContent, mcpForm, readMcpSource, savedMcpSource } from "../../../../../src/gui/frontend/features/mcp/mcp-editor.ts";

function editable(server: McpServerDraft | undefined) {
	if (!server || "raw" in server) throw new Error("服务不是可编辑对象");
	return server;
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
	const saved = savedMcpSource(content);
	const editor = mcpForm(saved);
	if (editor.mode !== "form") throw new Error("表单未加载");
	const draft = editor.draft;
	const server = draft.servers[0];
	if (!server) throw new Error("服务未加载");
	expect(mcpServerSummary(server)).toBe("example.com");
	expect(mcpDraftValue(draft)).toEqual(original);
	const copy = copyMcpServer(server, nextMcpName(draft, "docs-copy"));
	const changed = { ...editor, draft: { ...draft, servers: [{ ...server, name: "renamed" }, copy] } };
	expect(JSON.parse(mcpEditorContent(changed, saved) ?? "null")).toEqual({ ...original, mcpServers: { renamed: original.mcpServers.docs, "docs-copy": original.mcpServers.docs } });
	const restored = discardMcpEditor(saved, changed);
	if (restored.mode !== "form") throw new Error("表单未恢复");
	expect(mcpEditorContent(restored, saved)).toBe(content);
	const fromSource = mcpForm(readMcpSource(JSON.stringify({ ...original, autoEnableCodemode: true }), true));
	if (fromSource.mode !== "form") throw new Error("表单未加载");
	expect(mcpEditorContent(discardMcpEditor(saved, fromSource), saved)).toBe(content);
});

it("复制与编辑中间态保留重复行，不能序列化时仍有未保存修改", () => {
	const saved = savedMcpSource('{"mcpServers":{"one":{"command":"node","env":{"KEY":"value"}}}}');
	const editor = mcpForm(saved);
	if (editor.mode !== "form") throw new Error("表单未加载");
	const server = editable(editor.draft.servers[0]);
	if (!server.maps.env) throw new Error("服务未加载");
	const repeated = { ...server, maps: { ...server.maps, env: [...server.maps.env, { id: mcpId(), key: "KEY", value: "value" }] } };
	editor.draft = { ...editor.draft, servers: [repeated] };
	expect(mcpDraftIssues(editor.draft.servers)[0]?.issues).toContainEqual(expect.objectContaining({ field: "env" }));
	const copy = editable(copyMcpServer(repeated, "copy"));
	expect(copy.maps.env?.map(({ key, value }) => ({ key, value }))).toEqual([
		{ key: "KEY", value: "value" }, { key: "KEY", value: "value" },
	]);
	expect(mcpEditorContent(editor, saved)).toBeUndefined();
	expect(mcpEditorContent(discardMcpEditor(saved, editor), saved)).toBe(editor.source);
});

it("请求超时改回默认值后保留原文，无需保存", () => {
	const content = '{ "mcpServers": { "one": { "command": "node" } } }';
	const saved = savedMcpSource(content);
	const editor = mcpForm(saved);
	if (editor.mode !== "form") throw new Error("表单未加载");
	const server = editable(editor.draft.servers[0]);
	const timeout = DEFAULT_MCP_TIMEOUT_SECONDS + 1;
	const changed = { ...editor, draft: { ...editor.draft, servers: [{ ...server, config: { ...server.config, timeout } }] } };
	expect(JSON.parse(mcpEditorContent(changed, saved) ?? "null").mcpServers.one.timeout).toBe(timeout);
	const restored = { ...changed, draft: { ...changed.draft, servers: [{ ...server, config: { ...server.config, timeout: DEFAULT_MCP_TIMEOUT_SECONDS } }] } };
	expect(mcpEditorContent(restored, saved)).toBe(content);
});

it("认证模式只在读取时初始化，保存不包含界面状态", () => {
	const content = JSON.stringify({ mcpServers: {
		auto: { url: "https://example.com" },
		bearer: { url: "https://example.com", headers: { Authorization: "Bearer token", "X-Key": "value" } },
		headers: { url: "https://example.com", headers: { "X-Key": "value" } },
		provider: { url: "https://example.com", auth: { provider: "p" } },
	} });
	const draft = createMcpDraft(parseMcpConfig(content));
	expect(draft.servers.map(editable).map(({ authMode }) => authMode)).toEqual(["auto", "bearer", "headers", "provider"]);
	expect(mcpDraftValue(draft)).toEqual(JSON.parse(content));
});

it("新增服务自动避开等价名称，手动改名冲突时表单与源码均阻止保存", () => {
	const draft = createMcpDraft(parseMcpConfig('{"mcpServers":{"new_server":{"command":"node"},"docs":{"command":"uvx"}}}'));
	const added = createMcpServer(nextMcpName(draft), { command: "node" });
	expect(added.name).toBe("new-server-2");
	draft.servers.push(added);
	expect(validateMcpConfig(mcpDraftValue(draft))).toEqual([]);
	added.name = "new-server";
	expect(mcpDraftIssues(draft.servers).map(({ issues }) => issues.map(({ field }) => field)))
		.toEqual([["name"], [], ["name"]]);
	expect(validateMcpConfig(mcpDraftValue(draft)))
		.toEqual(["服务 new-server 与 new_server 名称冲突。"]);
});

it("调整工具规则顺序需要保存，表单回写保留规则优先级", () => {
	const content = '{"mcpServers":{"tools":{"command":"node","exposure":"codemode-deferred","toolExposure":{"get_*":"deferred","*":"hidden","get_one":"direct"}}}}';
	const saved = savedMcpSource(content);
	const editor = mcpForm(saved);
	if (editor.mode !== "form") throw new Error("表单未加载");
	const server = editable(editor.draft.servers[0]);
	if (!server.maps.toolExposure) throw new Error("规则未加载");
	const reordered = { ...server, maps: { ...server.maps, toolExposure: [...server.maps.toolExposure].reverse() } };
	const changed = { ...editor, draft: { ...editor.draft, servers: [reordered] } };
	const updated = mcpEditorContent(changed, saved);
	expect(updated).not.toBe(content);
	const config = parseMcpConfig(updated ?? "");
	expect(validateMcpConfig(config)).toEqual([]);
	const tools = config.mcpServers?.tools;
	if (!isRecord(tools) || !isRecord(tools.toolExposure)) throw new Error("规则未保存");
	expect(Object.keys(tools.toolExposure)).toEqual(["get_one", "*", "get_*"]);
});

it("服务和工具规则的 codemode 别名等价，修改无关字段保留原始别名", () => {
	const alias = "codemode-deferred";
	const config = { command: "node", exposure: alias, toolExposure: { "*": alias } };
	const content = JSON.stringify({ mcpServers: { tools: config } });
	const saved = savedMcpSource(content);
	const editor = mcpForm(saved);
	if (editor.mode !== "form") throw new Error("表单未加载");
	const update = (value: object) => mcpEditorContent({ ...editor, draft: createMcpDraft({ mcpServers: { tools: value } }) }, saved);
	expect(update({ command: "node", toolExposure: { "*": "codemode" } })).toBe(content);
	expect(parseMcpConfig(update({ ...config, enabled: false }) ?? "").mcpServers?.tools).toEqual({ ...config, enabled: false });
});

it("切换传输只清理不适用的连接字段", () => {
	const original = editable(createMcpServer("docs", { url: "https://example.com/mcp", auth: { provider: "provider" }, headers: { Authorization: "secret" }, oauth: { clientId: "id" }, enabled: false, timeout: 2.5, extra: true, toolExposure: { "*": "hidden" } }));
	original.config.protocol = "2026-07-28";
	const local = changeMcpTransport(original, false);
	local.config.command = "node";
	const saved = mcpDraftValue({ root: {}, servers: [local] });
	expect(validateMcpConfig(saved)).toEqual([]);
	expect(saved.mcpServers?.docs).toEqual({ type: "stdio", command: "node", enabled: false, protocol: "2026-07-28", timeout: 2.5, extra: true, toolExposure: { "*": "hidden" } });
	const stdio = createMcpServer("docs", { command: "node", args: ["server"], env: { SECRET: "token" }, cwd: ".", description: "docs" });
	const remote = changeMcpTransport(editable(stdio), true);
	expect(mcpDraftValue({ root: {}, servers: [remote] }).mcpServers?.docs).toEqual({ type: "http", url: "", description: "docs" });
});

it("导入支持整份配置与单个服务，不导入全局选项", () => {
	expect(importMcpServers('{"autoEnableCodemode":false,"mcpServers":{"one":{"command":"npx"},"two":{"url":"https://example.com/mcp"}}}').map(({ name }) => name)).toEqual(["one", "two"]);
	const servers = importMcpServers('{"command":"uvx","env":{"TOKEN":"${TOKEN}"}}');
	expect(mcpDraftValue({ root: {}, servers })).toEqual({ mcpServers: { "new-server": { command: "uvx", env: { TOKEN: "${TOKEN}" } } } });
	expect(() => importMcpServers('{"mcpServers":{}}')).toThrow("配置中没有服务");
});

it("损坏配置不能被当成空列表覆盖，单个损坏服务可保留修复", () => {
	for (const text of ["{", "[]", '{"mcpServers":true}']) expect(() => parseMcpConfig(text)).toThrow();
	const draft = createMcpDraft(parseMcpConfig('{"mcpServers":{"bad":false,"valid":{"command":"node"}}}'));
	expect(draft.servers).toHaveLength(2);
	const bad = draft.servers[0];
	if (!bad) throw new Error("服务未加载");
	expect(mcpServerSummary(bad)).toBe("配置需要修复");
	expect(mcpDraftValue(draft).mcpServers?.bad).toBe(false);
	expect(validateMcpConfig(mcpDraftValue(draft))).toHaveLength(1);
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
	const [preview] = mcpDraftIssues(importMcpServers(content));
	expect(preview?.issues.map(({ field }) => field)).toEqual(expect.arrayContaining([...fields]));
	const errors = validateMcpConfig(parseMcpConfig(content));
	for (const field of fields) expect(errors).toContainEqual(expect.stringContaining(`服务 docs / ${field}：`));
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
	expect(mcpDraftIssues(servers).flatMap(({ issues }) => issues)).toEqual([]);
	expect(mcpDraftValue({ root: {}, servers })).toEqual({ mcpServers });
});

it("启动命令粘贴保留引号内空格和空参数，不执行 shell", () => {
	expect(parseMcpCommand('npx -y server "path with spaces" \'\' path\\ with\\ spaces')).toEqual({ command: "npx", args: ["-y", "server", "path with spaces", "", "path with spaces"] });
	expect(parseMcpCommand('node "a\\\"b" \'$literal\'')).toEqual({ command: "node", args: ['a"b', "$literal"] });
	for (const command of ["", "node | cat", "node > output", "node && other", "KEY=value node", "node $(cmd)", "node `cmd`", "node \"unclosed", "node\\", "node\nother"]) expect(() => parseMcpCommand(command)).toThrow();
});
