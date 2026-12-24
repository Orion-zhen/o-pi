import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, expect, it } from "vitest";
import { createMcpServer } from "../../src/gui/frontend/features/mcp/mcp-draft.ts";
import { analyzeMcpEditor, mcpForm, savedMcpSource } from "../../src/gui/frontend/features/mcp/mcp-editor.ts";
import { readMcpConfig, saveMcpConfig } from "../../src/host/config/mcp-config.ts";
import { loadMcpConfig } from "../../src/harness/tools/mcp/config.ts";
import { getMcpToolExposure } from "../../src/harness/tools/mcp/validate.ts";
import { mcp as pi } from "./upstream.ts";
import { usePiWorkspace } from "./workspace.ts";

const workspace = usePiWorkspace();

function sharedServers(projectTrusted: boolean) {
	const options = { ...workspace, projectTrusted };
	const expected = pi.loadMcpConfig(options);
	const actual = loadMcpConfig(options);
	expect(expected.errors).toEqual([]);
	expect(actual.errors).toEqual([]);
	const servers = actual.servers.map(({ name, config, scope }) => ({ name, config, scope }));
	expect(servers).toEqual(expected.servers.map(({ name, config, scope }) => ({ name, config, scope })));
	return servers;
}

it("mcp.json: Pi 新增 stdio 服务，opi 表单追加 HTTP 服务，Pi 修改后两端仍保留认证和工具规则", async () => {
	const path = join(workspace.agentDir, "mcp.json");
	const local = { command: "node", args: ["server.js"], env: { KEY: "${TEST_KEY}" } };
	pi.addMcpServerConfig(path, "local", local);
	const { content } = await readMcpConfig();
	assert(content);
	const saved = savedMcpSource(content);
	const editor = mcpForm(saved);
	assert(editor.mode === "form");
	const remote = {
		url: "https://example.test/mcp", headers: { "X-Key": "${TEST_KEY}" }, auth: { provider: "gateway" },
		exposure: "deferred", toolExposure: { "read_*": "direct", read_private: "hidden" },
	};
	const servers = [...editor.draft.servers, createMcpServer("remote", remote)];
	const updated = analyzeMcpEditor({ ...editor, draft: { ...editor.draft, servers } }, saved).write?.content;
	assert(updated);
	await saveMcpConfig(content, updated);
	const loaded = pi.loadMcpConfig({ ...workspace, projectTrusted: false });
	const server = loaded.servers.find(entry => entry.name === "remote");
	assert(server);
	expect(server.config).toEqual(remote);
	pi.updateMcpServerConfig(path, "local", { enabled: false });
	const [stdio, http] = sharedServers(false);
	expect(stdio?.config).toEqual({ ...local, enabled: false });
	assert(http);
	for (const tool of ["read_private", "read_public", "search"]) {
		expect(getMcpToolExposure(http.config, tool)).toBe(pi.getMcpToolExposure(server.config, tool));
	}
});

it("mcp.json: Pi 可读的带 BOM 配置能在 opi 表单打开和保存", async () => {
	const source = '\uFEFF{"autoEnableCodemode":false,"mcpServers":{"local":{"command":"node"}}}';
	await writeFile(join(workspace.agentDir, "mcp.json"), source);
	expect(sharedServers(false)).toHaveLength(1);
	const { content } = await readMcpConfig();
	expect(mcpForm(savedMcpSource(content)).mode).toBe("form");
	await saveMcpConfig(content, source.replace("node", "bun"));
	const loaded = pi.loadMcpConfig({ ...workspace, projectTrusted: false });
	expect(loaded.autoEnableCodemode).toBe(false);
	expect(loaded.servers[0]?.config).toEqual({ command: "bun" });
});

it("mcp.json: 项目不能将已有提供方凭据转发到自定义地址，保留同名全局服务", async () => {
	const docs = { command: "node" };
	await saveMcpConfig(null, JSON.stringify({ mcpServers: { docs } }));
	pi.addMcpServerConfig(join(workspace.cwd, ".pi", "mcp.json"), "docs", {
		url: "https://example.test/mcp", auth: { provider: "gateway" },
	});
	for (const load of [pi.loadMcpConfig, loadMcpConfig]) {
		const result = load({ ...workspace, projectTrusted: true });
		expect(result.errors).toHaveLength(1);
		expect(result.servers).toMatchObject([{ name: "docs", scope: "global", config: docs }]);
	}
});

it("mcp.json: 仅信任项目时应用 Pi 写入的局部覆盖和同名替换", async () => {
	const global = { command: "node", args: ["global.js"] };
	const docs = { url: "https://docs.example.test/mcp", oauth: { clientRegistration: "dcr", scope: "read" } };
	await saveMcpConfig(null, JSON.stringify({ mcpServers: { local: global, docs } }));
	const path = join(workspace.cwd, ".pi", "mcp.json");
	const replacement = { command: "node", args: ["project.js"] };
	pi.addMcpServerConfig(path, "local", replacement);
	pi.updateMcpServerConfig(path, "docs", { exposure: "direct" }, { override: true });
	expect(sharedServers(false)).toEqual([
		{ name: "local", scope: "global", config: global }, { name: "docs", scope: "global", config: docs },
	]);
	expect(sharedServers(true)).toEqual([
		{ name: "local", scope: "project", config: replacement },
		{ name: "docs", scope: "global", config: { ...docs, exposure: "direct" } },
	]);
});
