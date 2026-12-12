import { DEFAULT_MCP_TIMEOUT_SECONDS } from "../../../../../src/harness/tools/mcp/types.ts";
import { describe, expect, it } from "vitest";
import { mcpObject, parseMcpConfig, validateMcpConfig, validateMcpServer } from "../../../../../src/gui/shared/config/mcp-validation.ts";
import { type McpServerDraft, changeMcpTransport, copyMcpServer, createMcpDraft, createMcpServer, importMcpServers, mcpDraftIssues, mcpId, mcpServerSummary, nextMcpName, mcpDraftValue } from "../../../../../src/gui/frontend/features/mcp/mcp-draft.ts";
import { parseMcpCommand } from "../../../../../src/gui/frontend/features/mcp/mcp-command.ts";
import { discardMcpEditor, mcpEditorView, mcpForm, readMcpSource, savedMcpSource } from "../../../../../src/gui/frontend/features/mcp/mcp-editor.ts";

function editable(server: McpServerDraft | undefined) {
	if (!server || "raw" in server) throw new Error("服务不是可编辑对象");
	return server;
}

it("编辑、复制、删除服务保留凭据、未知字段与全局选项", () => {
	const original = {
		autoEnableCodemode: false, extra: { untouched: true },
		mcpServers: {
			docs: { type: "streamable-http", url: "https://user:secret@example.com/private?token=hidden", headers: { Authorization: "Bearer ${TOKEN}" }, oauth: { clientSecret: "!secret-helper", custom: 1 }, extra: [1, 2] },
			local: { command: "uvx", args: ["server", "path with spaces", ""], env: { TOKEN: "${LOCAL_TOKEN}" }, enabled: false },
		},
	};
	const content = JSON.stringify(original);
	const editor = mcpForm(savedMcpSource(content));
	if (editor.mode !== "form") throw new Error("表单未加载");
	const draft = editor.draft;
	const server = draft.servers[0];
	if (!server) throw new Error("服务未加载");
	expect(mcpServerSummary(server)).toBe("example.com");
	expect(mcpDraftValue(draft)).toEqual(original);
	const copy = copyMcpServer(server, nextMcpName(draft, "docs-copy"));
	const changed = { ...editor, draft: { ...draft, servers: [{ ...server, name: "renamed" }, copy] } };
	expect(JSON.parse(mcpEditorView(changed).content ?? "null")).toEqual({ ...original, mcpServers: { renamed: original.mcpServers.docs, "docs-copy": original.mcpServers.docs } });
	const restored = discardMcpEditor(savedMcpSource(content), changed);
	if (restored.mode !== "form") throw new Error("表单未恢复");
	expect(mcpEditorView(restored).content).toBe(content);
	const fromSource = mcpForm(readMcpSource(JSON.stringify({ ...original, autoEnableCodemode: true }), true));
	if (fromSource.mode !== "form") throw new Error("表单未加载");
	const sourceRestored = discardMcpEditor(savedMcpSource(content), fromSource);
	if (sourceRestored.mode !== "form") throw new Error("表单未恢复");
	expect(sourceRestored.draft.servers.map(editable).map(({ id, args, maps }) => ({ id, args, maps })))
		.toEqual(fromSource.draft.servers.map(editable).map(({ id, args, maps }) => ({ id, args, maps })));
	expect(mcpEditorView(sourceRestored).content).toBe(content);
});

it("草稿比较忽略界面状态与行 ID，保留未知字段中的同名属性", () => {
	const content = '{ "id": 1, "mcpServers": { "one": { "command": "node", "id": 2, "authMode": "extension", "env": { "KEY": "value" } } } }';
	const editor = mcpForm(savedMcpSource(content));
	if (editor.mode !== "form") throw new Error("表单未加载");
	expect(editor.draft.root).not.toHaveProperty("mcpServers");
	const server = editable(editor.draft.servers[0]);
	editor.draft = { ...editor.draft, servers: [{ ...copyMcpServer(server, server.name), authMode: "headers" }] };
	expect(mcpEditorView(editor).content).toBe(content);
	editor.draft = { ...editor.draft, root: { ...editor.draft.root, id: 3 } };
	expect(JSON.parse(mcpEditorView(editor).content ?? "null").id).toBe(3);
});

it("复制与编辑中间态保留重复行，不能序列化时仍有未保存修改", () => {
	const editor = mcpForm(savedMcpSource('{"mcpServers":{"one":{"command":"node","env":{"KEY":"value"}}}}'));
	if (editor.mode !== "form") throw new Error("表单未加载");
	const server = editable(editor.draft.servers[0]);
	if (!server.maps.env) throw new Error("服务未加载");
	const repeated = { ...server, maps: { ...server.maps, env: [...server.maps.env, { id: mcpId(), key: "KEY", value: "value" }] } };
	editor.draft = { ...editor.draft, servers: [repeated] };
	const copy = editable(copyMcpServer(repeated, "copy"));
	expect(copy.maps.env?.map(({ key, value }) => ({ key, value }))).toEqual([
		{ key: "KEY", value: "value" }, { key: "KEY", value: "value" },
	]);
	expect(mcpEditorView(editor).content).toBeUndefined();
	expect(mcpEditorView(discardMcpEditor(savedMcpSource(editor.source), editor)).content).toBe(editor.source);
});

it("请求超时改回默认值后保留原文，无需保存", () => {
	const content = '{ "mcpServers": { "one": { "command": "node" } } }';
	const editor = mcpForm(savedMcpSource(content));
	if (editor.mode !== "form") throw new Error("表单未加载");
	const server = editable(editor.draft.servers[0]);
	const timeout = DEFAULT_MCP_TIMEOUT_SECONDS + 1;
	const changed = { ...editor, draft: { ...editor.draft, servers: [{ ...server, config: { ...server.config, timeout } }] } };
	expect(JSON.parse(mcpEditorView(changed).content ?? "null").mcpServers.one.timeout).toBe(timeout);
	const restored = { ...changed, draft: { ...changed.draft, servers: [{ ...server, config: { ...server.config, timeout: DEFAULT_MCP_TIMEOUT_SECONDS } }] } };
	expect(mcpEditorView(restored).content).toBe(content);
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

it("损坏和空文件保留原文，显式源码编辑不改变格式", () => {
	for (const content of ["", "{", '{"mcpServers":false}']) expect(mcpEditorView(mcpForm(savedMcpSource(content))).content).toBe(content);
	const content = ' \n{"mcpServers":{}}\n';
	expect(mcpEditorView(mcpForm(savedMcpSource(content))).content).toBe(content);
	expect(mcpEditorView(readMcpSource(content)).content).toBe(content);
});

it("草稿保留重名和未完成的键值行，阻止静默覆盖", () => {
	const draft = createMcpDraft(parseMcpConfig('{"mcpServers":{"a-b":{"command":"node","env":{"KEY":"one"}},"other":{"command":"uvx"}}}'));
	const first = editable(draft.servers[0]), second = editable(draft.servers[1]);
	second.name = "a_b";
	first.maps.env?.push({ id: 1, key: "KEY", value: "two" }, { id: 2, key: "", value: "unfinished" });
	expect(mcpDraftIssues(draft.servers)[0]?.issues).toEqual(expect.arrayContaining([
		expect.objectContaining({ field: "name" }), expect.objectContaining({ field: "env" }),
	]));
	expect(first.maps.env).toHaveLength(3);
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
	const editor = mcpForm(savedMcpSource(content));
	if (editor.mode !== "form") throw new Error("表单未加载");
	const server = editable(editor.draft.servers[0]);
	if (!server.maps.toolExposure) throw new Error("规则未加载");
	const reordered = { ...server, maps: { ...server.maps, toolExposure: [...server.maps.toolExposure].reverse() } };
	const changed = { ...editor, draft: { ...editor.draft, servers: [reordered] } };
	const view = mcpEditorView(changed);
	expect(view.content).not.toBe(content);
	const saved = parseMcpConfig(view.content ?? "");
	expect(validateMcpConfig(saved)).toEqual([]);
	const tools = saved.mcpServers?.tools;
	if (!mcpObject(tools) || !mcpObject(tools.toolExposure)) throw new Error("规则未保存");
	expect(Object.keys(tools.toolExposure)).toEqual(["get_one", "*", "get_*"]);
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
	for (const text of ["[]", "{", "{}", '{"mcpServers":{}}', '{"mcpServers":[]}']) expect(() => importMcpServers(text)).toThrow();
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

describe("保存前校验服务字段", () => {
	it.each([
		{ command: "" }, { command: "node", args: "server" }, { command: "node", env: { KEY: 1 } },
		{ command: "node", protocol: "unsupported" }, { command: "node", timeout: 0 }, { command: "node", timeout: -1 }, { command: "node", enabled: "true" },
		{ url: "ftp://example.com" }, { url: "https://example.com", headers: [] },
		{ url: "http://example.com", auth: { provider: "p" } }, { url: "https://example.com", auth: { provider: "" } },
		{ command: "node", toolExposure: { "*": "unknown" } },
	])("拒绝 %j", (config) => expect(validateMcpServer("valid", config).length).toBeGreaterThan(0));

	it.each([
		[{ type: "sse", url: "https://example.com" }, "不支持旧 SSE，请使用 Streamable HTTP 地址。"],
		[{ type: "udp", command: "node" }, "连接类型必须是 stdio 或 HTTP。"],
		[{ type: "http" }, "请填写启动程序或 HTTP 服务地址。"],
	] as const)("只报告对应的连接问题，同时保留其他字段诊断：%j", (config, message) => {
		const issues = validateMcpServer("valid", { ...config, enabled: "yes" });
		expect(issues.filter((issue) => issue.field === "type")).toEqual([{ field: "type", message }]);
		expect(issues.some((issue) => issue.field === "enabled")).toBe(true);
	});

	it.each([
		{ callbackPort: 0 }, { callbackPort: 1.5 }, { callbackPort: 65536 },
		{ callbackUrl: "https://localhost/callback" }, { callbackUrl: "http://evil.example/callback" },
		{ callbackUrl: "http://localhost/callback?query=1" }, { callbackUrl: "http://localhost:123/callback", callbackPort: 456 },
		{ clientRegistration: "cimd", clientId: "id" }, { clientRegistration: "cimd", clientName: "name" },
		{ clientRegistration: "cimd", callbackUrl: "http://[::1]/callback" }, { clientRegistration: "cimd", callbackUrl: "http://localhost/other" },
		{ authServerMetadataUrl: "http://example.com/metadata" }, { clientName: " " },
		{ clientRegistration: ["dcr"] }, { clientRegistration: ["cimd"] },
	])("拒绝不合法的 OAuth %j", (oauth) => expect(validateMcpServer("valid", { url: "https://example.com", oauth }).length).toBeGreaterThan(0));

	it("接受完整 OAuth、回环认证与旧暴露别名", () => {
		for (const clientRegistration of ["auto", "dcr", "cimd"]) {
			const config = { mcpServers: { server: { url: "https://example.com/mcp", oauth: { clientRegistration } } } };
			expect(validateMcpConfig(config)).toEqual([]);
			expect(mcpDraftValue(createMcpDraft(config))).toEqual(config);
		}
		expect(validateMcpConfig(parseMcpConfig(JSON.stringify({ autoEnableCodemode: true, mcpServers: {
			remote: { type: "streamable-http", url: "http://127.0.0.1/mcp", auth: { provider: "p" }, exposure: "codemode-deferred", toolExposure: { "*": "codemode-deferred" }, oauth: {
				clientId: "id", clientSecret: "${SECRET}", callbackUrl: "http://localhost:8765/callback", callbackPort: 8765,
				scope: "read write", clientName: "client", clientRegistration: "dcr", authServerMetadataUrl: "https://example.com/metadata",
			} },
		} })))).toEqual([]);
	});
});

it("源码与表单共用键名校验，表单额外拒绝 JSON 无法表达的重复行", () => {
	for (const config of [
		{ url: "https://example.com", headers: { Authorization: "one", authorization: "two" } },
		{ url: "https://example.com", headers: { "": "value" } },
		{ command: "node", env: { "": "value" } },
		{ command: "node", toolExposure: { "": "hidden" } },
	]) {
		const content = JSON.stringify({ mcpServers: { one: config } });
		const draft = createMcpDraft(parseMcpConfig(content));
		expect(validateMcpConfig(parseMcpConfig(content)).length).toBeGreaterThan(0);
		expect(mcpDraftIssues(draft.servers).flatMap(({ issues }) => issues).length).toBeGreaterThan(0);
	}
});

it("源码拒绝空文本，不能通过切换表单绕过清空配置的要求", () => {
	for (const content of ["", " ", "\n\t"]) {
		expect(() => parseMcpConfig(content)).toThrow("请使用 {} 清空配置");
		const source = readMcpSource(content, true);
		expect(source.parsed).toEqual({ state: "invalid", message: expect.stringContaining("请使用 {} 清空配置") });
		expect(source.sourceEdited).toBe(true);
		expect(mcpEditorView(source).content).toBe(content);
	}
	expect(savedMcpSource("")).toMatchObject({ parsed: { state: "parsed", value: {} }, sourceEdited: false });
});

it("启动命令粘贴保留引号内空格和空参数，不执行 shell", () => {
	expect(parseMcpCommand('npx -y server "path with spaces" \'\' path\\ with\\ spaces')).toEqual({ command: "npx", args: ["-y", "server", "path with spaces", "", "path with spaces"] });
	expect(parseMcpCommand('node "a\\\"b" \'$literal\'')).toEqual({ command: "node", args: ['a"b', "$literal"] });
	for (const command of ["", "node | cat", "node > output", "node && other", "KEY=value node", "node $(cmd)", "node `cmd`", "node \"unclosed", "node\\", "node\nother"]) expect(() => parseMcpCommand(command)).toThrow();
});
