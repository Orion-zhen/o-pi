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

const optionalString = { type: "string" };
const LISTING_ERRORS = {
	type: "array",
	description: "Servers that could not be listed",
	items: {
		type: "object",
		properties: { server: { type: "string" }, error: { type: "string" } },
		required: ["server", "error"],
	},
};
const LIST_OUTPUT_SCHEMA = {
	type: "object",
	properties: {
		server: optionalString,
		resources: {
			type: "array",
			items: {
				type: "object",
				properties: {
					server: { type: "string" },
					uri: { type: "string" },
					name: { type: "string" },
					title: optionalString,
					description: optionalString,
					mimeType: optionalString,
					size: { type: "number" },
				},
				required: ["server", "uri", "name"],
			},
		},
		nextCursor: optionalString,
		errors: LISTING_ERRORS,
	},
	required: ["resources"],
};
const LIST_TEMPLATES_OUTPUT_SCHEMA = {
	type: "object",
	properties: {
		server: optionalString,
		resourceTemplates: {
			type: "array",
			items: {
				type: "object",
				properties: {
					server: { type: "string" },
					uriTemplate: { type: "string", description: "RFC 6570 URI template" },
					name: { type: "string" },
					title: optionalString,
					description: optionalString,
					mimeType: optionalString,
				},
				required: ["server", "uriTemplate", "name"],
			},
		},
		nextCursor: optionalString,
		errors: LISTING_ERRORS,
	},
	required: ["resourceTemplates"],
};
const READ_OUTPUT_SCHEMA = {
	type: "object",
	properties: {
		server: { type: "string" },
		uri: { type: "string" },
		contents: {
			type: "array",
			items: {
				anyOf: [
					{
						type: "object",
						properties: { uri: { type: "string" }, mimeType: optionalString, text: { type: "string" } },
						required: ["uri", "text"],
					},
					{
						type: "object",
						properties: {
							uri: { type: "string" },
							mimeType: optionalString,
							blob: { type: "string", description: "base64" },
						},
						required: ["uri", "blob"],
					},
				],
			},
		},
	},
	required: ["server", "uri", "contents"],
};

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

	const list = async <T extends Resource | ResourceTemplate>(
		params: Static<typeof LIST_PARAMETERS>,
		signal: AbortSignal | undefined,
		key: "resources" | "resourceTemplates",
		page: (
			server: McpResourceServer,
			cursor: string | undefined,
			options: McpRequestOptions,
		) => Promise<{
			items: T[];
			nextCursor: string | undefined;
		}>,
		all: (server: McpResourceServer, options: McpRequestOptions) => Promise<T[]>,
	) => {
		const serverName = params.server?.trim();
		const cursor = params.cursor?.trim() || undefined;
		const visible = (item: T) => !isMcpAppResource(item);
		if (serverName) {
			const server = findServer(serverName);
			const result = await page(server, cursor, { ...(signal && { signal }), timeoutMs: server.timeoutMs });
			return {
				server: server.name,
				[key]: result.items.filter(visible).map((item) => listed(server.name, item)),
				...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }),
			};
		}
		if (cursor) throw new Error("cursor can only be used when a server is specified");
		const servers = [...options.servers()].sort((a, b) => a.name.localeCompare(b.name));
		const results = await Promise.all(servers.map(async server => {
			try {
				const values = await all(server, { ...(signal && { signal }), timeoutMs: server.timeoutMs });
				return { items: values.filter(visible).map(item => listed(server.name, item)) };
			} catch (error) { return { error: { server: server.name, error: errorMessage(error) } }; }
		}));
		const items = results.flatMap(result => result.items ?? []);
		const errors = results.flatMap(result => result.error ?? []);
		return { [key]: items, ...(errors.length > 0 ? { errors } : {}) };
	};

	const listResources: McpDefinition<typeof LIST_PARAMETERS> = {
		name: LIST_MCP_RESOURCES_TOOL,
		label: LIST_MCP_RESOURCES_TOOL,
		description:
			"Lists resources provided by MCP servers. Resources allow servers to share data that provides context to language models, such as files, database schemas, or application-specific information. Prefer resources over web search when possible.",
		parameters: LIST_PARAMETERS,
		outputSchema: Type.Unsafe(LIST_OUTPUT_SCHEMA),
		exposure: toToolExposure(options.exposure),
		annotations: readOnly,
		async execute(_toolCallId, params, signal) {
			const payload = await list(
				params,
				signal,
				"resources",
				async (server, cursor, requestOptions) => {
					const result = await server.resourcesPage(cursor, requestOptions);
					return { items: result.resources, nextCursor: result.nextCursor };
				},
				(server, requestOptions) => server.allResources(requestOptions),
			);
			return jsonResult(LIST_MCP_RESOURCES_TOOL, payload);
		},
	};

	const listTemplates: McpDefinition<typeof LIST_PARAMETERS> = {
		name: LIST_MCP_RESOURCE_TEMPLATES_TOOL,
		label: LIST_MCP_RESOURCE_TEMPLATES_TOOL,
		description:
			"Lists resource templates provided by MCP servers. Parameterized resource templates allow servers to share data that takes parameters and provides context to language models, such as files, database schemas, or application-specific information. Prefer resource templates over web search when possible.",
		parameters: LIST_PARAMETERS,
		outputSchema: Type.Unsafe(LIST_TEMPLATES_OUTPUT_SCHEMA),
		exposure: toToolExposure(options.exposure),
		annotations: readOnly,
		async execute(_toolCallId, params, signal) {
			const payload = await list(
				params,
				signal,
				"resourceTemplates",
				async (server, cursor, requestOptions) => {
					const result = await server.resourceTemplatesPage(cursor, requestOptions);
					return { items: result.resourceTemplates, nextCursor: result.nextCursor };
				},
				(server, requestOptions) => server.allResourceTemplates(requestOptions),
			);
			return jsonResult(LIST_MCP_RESOURCE_TEMPLATES_TOOL, payload);
		},
	};

	const readResource: McpDefinition<typeof READ_PARAMETERS> = {
		name: READ_MCP_RESOURCE_TOOL,
		label: READ_MCP_RESOURCE_TOOL,
		description: "Read a specific resource from an MCP server given the server name and resource URI.",
		parameters: READ_PARAMETERS,
		outputSchema: Type.Unsafe(READ_OUTPUT_SCHEMA),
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

	return [listResources, listTemplates, readResource];
}
