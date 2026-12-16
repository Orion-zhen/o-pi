import { errorMessage } from "../server.ts";
import type { ImageContent, JsonValue, TextContent } from "@earendil-works/pi-ai";
import {
	type ContentBlock,
	type ListResourcesResult,
	type ListResourceTemplatesResult,
	limitMcpContent,
	type McpRequestOptions,
	type ReadResourceResult,
	type Resource,
	type ResourceTemplate,
	toMcpModelContent,
} from "@earendil-works/pi-mcp";
import { type Static, Type } from "typebox";
import {
	LIST_MCP_RESOURCE_TEMPLATES_TOOL,
	LIST_MCP_RESOURCES_TOOL,
	READ_MCP_RESOURCE_TOOL,
} from "../types.ts";
import type { McpExposure } from "../types.ts";
import { type McpToolDetails, type McpDefinition, saveToTempFile, toToolExposure } from "./definition.ts";

export interface McpResourceServer {
	name: string;
	timeoutMs: number;
	resourcesPage(cursor: string | undefined, options: McpRequestOptions): Promise<ListResourcesResult>;
	resourceTemplatesPage(cursor: string | undefined, options: McpRequestOptions): Promise<ListResourceTemplatesResult>;
	allResources(options: McpRequestOptions): Promise<Resource[]>;
	allResourceTemplates(options: McpRequestOptions): Promise<ResourceTemplate[]>;
	readResource(uri: string, options: McpRequestOptions): Promise<ReadResourceResult>;
}

function isMcpAppResource(item: { uri?: string; uriTemplate?: string; mimeType?: string }): boolean {
	const uri = item.uri ?? item.uriTemplate ?? "";
	return uri.startsWith("ui://") || /;\s*profile\s*=\s*"?mcp-app"?/i.test(item.mimeType ?? "");
}

function listed(server: string, item: (Resource | ResourceTemplate) & { icons?: unknown }) {
	const { _meta, icons: _icons, ...rest } = item;
	return { server, ...rest };
}

const LIST_PARAMETERS = Type.Object({
	server: Type.Optional(Type.String({ description: "MCP server name. Omit to list every server with resources." })),
	cursor: Type.Optional(Type.String({ description: "Opaque cursor from a previous call with the same server; omit for the first page." })),
}, { additionalProperties: false });
const READ_PARAMETERS = Type.Object({
	server: Type.String({ description: "MCP server name exactly as configured. Must match the 'server' field returned by list_mcp_resources." }),
	uri: Type.String({ description: "Resource URI to read. Must be one of the URIs returned by list_mcp_resources." }),
}, { additionalProperties: false });

const RESOURCE_FIELDS = {
	name: Type.String(),
	title: Type.Optional(Type.String()),
	description: Type.Optional(Type.String()),
	mimeType: Type.Optional(Type.String()),
};
const LIST_ERRORS = Type.Optional(Type.Array(
	Type.Object({ server: Type.String(), error: Type.String() }),
	{ description: "Servers that could not be listed" },
));
const READ_OUTPUT_SCHEMA = Type.Object({
	server: Type.String(),
	uri: Type.String(),
	contents: Type.Array(Type.Union([
		Type.Object({ uri: Type.String(), mimeType: Type.Optional(Type.String()), text: Type.String() }),
		Type.Object({ uri: Type.String(), mimeType: Type.Optional(Type.String()), blob: Type.String({ description: "base64" }) }),
	])),
});

type ListKey = "resources" | "resourceTemplates";

function visibleItems(server: string, items: (Resource | ResourceTemplate)[]) {
	return items.filter(item => !isMcpAppResource(item)).map(item => listed(server, item));
}

async function jsonResult(
	tool: string,
	payload: Record<string, unknown> & { server?: string },
): Promise<{ content: (TextContent | ImageContent)[]; details: McpToolDetails; structuredContent: JsonValue }> {
	const { content, fullOutputPath } = await limitMcpContent(
		[{ type: "text", text: JSON.stringify(payload) }],
		saveToTempFile,
	);
	return {
		content,
		details: { server: payload.server ?? "", tool, ...(fullOutputPath ? { fullOutputPath } : {}) },
		structuredContent: payload as JsonValue,
	};
}

export function createMcpResourceToolDefinitions(options: {
	exposure: McpExposure;
	servers: () => readonly McpResourceServer[];
}): McpDefinition[] {
	const readOnly = { readOnlyHint: true };

	const findServer = (name: string): McpResourceServer => {
		const servers = options.servers();
		const server = servers.find((candidate) => candidate.name === name);
		if (server) return server;
		const available = servers.map((candidate) => candidate.name).join(", ");
		throw new Error(
			`MCP server "${name}" has no resources${available ? `. Servers with resources: ${available}` : ""}`,
		);
	};

	async function list(key: ListKey, params: Static<typeof LIST_PARAMETERS>, signal: AbortSignal | undefined) {
		const serverName = params.server?.trim();
		const cursor = params.cursor?.trim() || undefined;
		const request = (server: McpResourceServer) => ({ ...(signal && { signal }), timeoutMs: server.timeoutMs });
		if (serverName) {
			const server = findServer(serverName);
			const page = (items: (Resource | ResourceTemplate)[], nextCursor: string | undefined) => ({
				server: server.name,
				[key]: visibleItems(server.name, items),
				...(nextCursor === undefined ? {} : { nextCursor }),
			});
			if (key === "resources") {
				const result = await server.resourcesPage(cursor, request(server));
				return page(result.resources, result.nextCursor);
			}
			const result = await server.resourceTemplatesPage(cursor, request(server));
			return page(result.resourceTemplates, result.nextCursor);
		}
		if (cursor) throw new Error("cursor can only be used when a server is specified");
		const servers = [...options.servers()].sort((a, b) => a.name.localeCompare(b.name));
		const results = await Promise.all(servers.map(async server => {
			try {
				const values = key === "resources"
					? await server.allResources(request(server))
					: await server.allResourceTemplates(request(server));
				return { items: visibleItems(server.name, values) };
			} catch (error) {
				return { error: { server: server.name, error: errorMessage(error) } };
			}
		}));
		const items = results.flatMap(result => result.items ?? []);
		const errors = results.flatMap(result => result.error ?? []);
		return { [key]: items, ...(errors.length > 0 ? { errors } : {}) };
	}

	function listTool(key: ListKey, description: string): McpDefinition<typeof LIST_PARAMETERS> {
		const name = key === "resources" ? LIST_MCP_RESOURCES_TOOL : LIST_MCP_RESOURCE_TEMPLATES_TOOL;
		const item = key === "resources"
			? Type.Object({ server: Type.String(), uri: Type.String(), ...RESOURCE_FIELDS, size: Type.Optional(Type.Number()) })
			: Type.Object({ server: Type.String(), uriTemplate: Type.String({ description: "RFC 6570 URI template" }), ...RESOURCE_FIELDS });
		return {
			name,
			label: name,
			description,
			parameters: LIST_PARAMETERS,
			outputSchema: Type.Object({
				server: Type.Optional(Type.String()),
				[key]: Type.Array(item),
				nextCursor: Type.Optional(Type.String()),
				errors: LIST_ERRORS,
			}),
			exposure: toToolExposure(options.exposure),
			annotations: readOnly,
			async execute(_toolCallId, params, signal) {
				return jsonResult(name, await list(key, params, signal));
			},
		};
	}

	const readResource: McpDefinition<typeof READ_PARAMETERS> = {
		name: READ_MCP_RESOURCE_TOOL,
		label: READ_MCP_RESOURCE_TOOL,
		description: "Read a specific resource from an MCP server given the server name and resource URI.",
		parameters: READ_PARAMETERS,
		outputSchema: READ_OUTPUT_SCHEMA,
		exposure: toToolExposure(options.exposure),
		annotations: readOnly,
		async execute(_toolCallId, params, signal) {
			const serverName = params.server.trim();
			const uri = params.uri.trim();
			if (!serverName) throw new Error("server must be provided");
			if (!uri) throw new Error("uri must be provided");
			const server = findServer(serverName);
			const result = await server.readResource(uri, { ...(signal && { signal }), timeoutMs: server.timeoutMs });

			const blocks: ContentBlock[] = result.contents.flatMap((contents) => [
				...(result.contents.length > 1 ? [{ type: "text" as const, text: `${contents.uri}:` }] : []),
				{ type: "resource" as const, resource: contents },
			]);
			const converted = await toMcpModelContent(server.name, { content: blocks }, { saveOutput: saveToTempFile });
			const { content, fullOutputPath } = await limitMcpContent(
				converted.length > 0 ? converted : [{ type: "text", text: `Resource ${uri} is empty.` }],
				saveToTempFile,
			);
			const contents = result.contents.map(({ _meta: _ignored, ...rest }) => rest);
			return {
				content,
				details: {
					server: server.name,
					tool: READ_MCP_RESOURCE_TOOL,
					...(fullOutputPath ? { fullOutputPath } : {}),
				},
				structuredContent: { server: server.name, uri, contents } as JsonValue,
			};
		},
	};

	return [
		listTool("resources", "Lists resources provided by MCP servers. Resources allow servers to share data that provides context to language models, such as files, database schemas, or application-specific information. Prefer resources over web search when possible."),
		listTool("resourceTemplates", "Lists resource templates provided by MCP servers. Parameterized resource templates allow servers to share data that takes parameters and provides context to language models, such as files, database schemas, or application-specific information. Prefer resource templates over web search when possible."),
		readResource,
	];
}
