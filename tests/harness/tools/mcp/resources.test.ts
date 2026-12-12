import { type JsonObject, validateToolArguments } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { createMcpResourceToolDefinitions, type McpResourceServer } from "../../../../src/harness/tools/mcp/catalog/resources.ts";

const resource = { name: "Guide", uri: "docs://guide" };
const docs: McpResourceServer = {
	name: "docs", timeoutMs: 1000,
	async resourcesPage(cursor) {
		return cursor === "next" ? { resources: [resource] } : { resources: [], nextCursor: "next" };
	},
	async allResources() { return [resource]; },
	async readResource(uri) { return { contents: [{ uri, text: "Guide text" }] }; },
	async resourceTemplatesPage(cursor) { return { resourceTemplates: [{ name: cursor ?? "first", uriTemplate: "docs://{name}" }] }; },
	async allResourceTemplates() {
		return [
			{ name: "Guide", uriTemplate: "docs://{name}", _meta: { private: true } },
			{ name: "Panel", uriTemplate: "ui://{name}" },
			{ name: "App", uriTemplate: "docs://app/{name}", mimeType: "text/html; profile=mcp-app" },
		];
	},
};
async function unavailable(): Promise<never> { throw new Error("unavailable"); }
const offline = { ...docs, name: "offline", allResources: unavailable, allResourceTemplates: unavailable };
const tools = createMcpResourceToolDefinitions({ exposure: "direct", servers: () => [docs, offline] });

async function call(name: string, args: JsonObject) {
	const tool = tools.find(candidate => candidate.name === name);
	if (!tool) throw new Error(name);
	const params = validateToolArguments(tool, { type: "toolCall", id: "1", name, arguments: args });
	return tool.execute("1", params);
}

it("按指定 MCP 服务分页，读取时去掉参数两端空白", async () => {
	expect((await call("list_mcp_resources", { server: " docs ", cursor: " " })).structuredContent).toEqual({ server: "docs", resources: [], nextCursor: "next" });
	expect(await call("list_mcp_resources", { server: " docs ", cursor: " next " })).toMatchObject({
		details: { server: "docs" }, structuredContent: { resources: [{ ...resource, server: "docs" }] },
	});
	expect((await call("list_mcp_resource_templates", { server: " docs ", cursor: 2 })).structuredContent).toMatchObject({ resourceTemplates: [{ name: "2" }] });
	expect((await call("read_mcp_resource", { server: " docs ", uri: " docs://guide " })).structuredContent).toMatchObject({ server: "docs", uri: resource.uri });
	await expect(call("read_mcp_resource", { server: "docs", uri: " " })).rejects.toThrow("uri must be provided");
	await expect(call("read_mcp_resource", { server: " ", uri: resource.uri })).rejects.toThrow("server must be provided");
});

it("未指定服务时保留部分成功的资源并拒绝孤立游标", async () => {
	expect((await call("list_mcp_resources", { server: null })).structuredContent).toEqual({
		resources: [{ ...resource, server: "docs" }], errors: [{ server: "offline", error: "unavailable" }],
	});
	await expect(call("list_mcp_resources", { server: " ", cursor: "next" })).rejects.toThrow("cursor can only be used");
	await expect(call("list_mcp_resources", { server: {} })).rejects.toThrow("Validation failed");
});

it("跨服务汇总资源模板时排除应用界面和私有元数据", async () => {
	expect((await call("list_mcp_resource_templates", {})).structuredContent).toEqual({
		resourceTemplates: [{ server: "docs", name: "Guide", uriTemplate: "docs://{name}" }],
		errors: [{ server: "offline", error: "unavailable" }],
	});
});
