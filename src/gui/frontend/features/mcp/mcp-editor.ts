import { DEFAULT_MCP_TIMEOUT_SECONDS } from "../../../../harness/tools/mcp/types.ts";
import { configDraftText } from "@/forms/use-config-draft.ts";
import { equalConfigValues } from "../../../../harness/workspace/config/values.ts";
import { mcpObject, parseMcpConfig, type McpConfig } from "../../../shared/config/mcp-validation.ts";
import { createMcpDraft, mcpDraftSerializable, mcpDraftValue, mcpMapFields, type McpDraft } from "./mcp-draft.ts";

type ParsedMcp = { state: "parsed"; value: McpConfig } | { state: "invalid"; message: string };
export type McpEditor = { sourceEdited: boolean } & (
	| { mode: "source"; content: string; parsed: ParsedMcp }
	| { mode: "form"; draft: McpDraft; baselineDraft: McpDraft; source: string }
);

type McpSource = Extract<McpEditor, { mode: "source" }>;

export function savedMcpSource(original: string | null): McpSource {
	const { content, formText } = configDraftText(original, "{}");
	return { ...readMcpSource(formText), content };
}

export function readMcpSource(content: string, sourceEdited = false): McpSource {
	try {
		const value = parseMcpConfig(content);
		return { mode: "source", content, parsed: { state: "parsed", value }, sourceEdited };
	} catch (error) {
		// 损坏配置保留原文，交给 JSON 编辑器修复。
		return { mode: "source", content, parsed: { state: "invalid", message: error instanceof Error ? error.message : String(error) }, sourceEdited };
	}
}

export function mcpForm(source: McpSource): McpEditor {
	if (source.parsed.state === "invalid") return source;
	const draft = createMcpDraft(source.parsed.value);
	return { mode: "form", draft, baselineDraft: draft, source: source.content, sourceEdited: source.sourceEdited };
}

export function discardMcpEditor(saved: McpSource, editor: McpEditor): McpEditor {
	if (editor.mode === "source") return saved;
	if (saved.content === editor.source) return { ...editor, draft: editor.baselineDraft, sourceEdited: false };
	const restored = mcpForm(saved);
	if (restored.mode === "source") return restored;
	const previous = new Map(editor.baselineDraft.servers.map((server) => [server.name, server]));
	const draft: McpDraft = { ...restored.draft, servers: restored.draft.servers.map((server) => {
		const original = previous.get(server.name);
		if (!original) return server;
		if ("raw" in server || "raw" in original) return { ...server, id: original.id };
		const maps = { ...server.maps };
		for (const field of mcpMapFields) {
			const rows = maps[field];
			if (rows) maps[field] = rows.map((row) => ({ ...row, id: original.maps[field]?.find((item) => item.key === row.key)?.id ?? row.id }));
		}
		return { ...server, id: original.id, maps,
			...(server.args && { args: server.args.map((arg, index) => ({ ...arg, id: original.args?.[index]?.id ?? arg.id })) }),
		};
	}) };
	return { ...restored, draft, baselineDraft: draft };
}

function comparableConfig({ mcpServers, ...root }: McpConfig): unknown {
	return { ...root, mcpServers: Object.fromEntries(Object.entries(mcpServers ?? {}).map(([name, raw]) => {
		if (!mcpObject(raw)) return [name, raw];
		const value = { ...raw };
		if (value.enabled === true) delete value.enabled;
		if (value.timeout === DEFAULT_MCP_TIMEOUT_SECONDS) delete value.timeout;
		if (value.exposure === "codemode" || value.exposure === "codemode-deferred") delete value.exposure;
		if (value.type === "streamable-http" || value.type === undefined && typeof value.url === "string") value.type = "http";
		else if (value.type === undefined && typeof value.command === "string") value.type = "stdio";
		for (const field of ["cwd", "description"]) if (value[field] === "") delete value[field];
		if (Array.isArray(value.args) && !value.args.length) delete value.args;
		for (const field of ["env", "headers", "toolExposure", "oauth"]) {
			const entry = value[field];
			if (!mcpObject(entry)) continue;
			const map = { ...entry };
			if (field === "oauth" && map.clientRegistration === "dcr") delete map.clientRegistration;
			if (!Object.keys(map).length) delete value[field];
			// 工具通配规则按顺序匹配，不能像普通对象一样忽略键顺序。
			else value[field] = field === "toolExposure" ? Object.entries(map).map(([key, exposure]) => [key, exposure === "codemode-deferred" ? "codemode" : exposure]) : map;
		}
		return [name, value];
	})) };
}

export function mcpDraftChanged(before: McpConfig | undefined, after: McpConfig | undefined): boolean {
	return before === undefined || after === undefined || !equalConfigValues(comparableConfig(before), comparableConfig(after));
}

type McpEditorView =
	| { state: "parsed"; content: string; value: McpConfig }
	| { state: "invalid"; content: string; value: undefined; message: string }
	| { state: "unserializable"; content: undefined; value: undefined };

export function mcpEditorView(editor: McpEditor): McpEditorView {
	if (editor.mode === "source") return editor.parsed.state === "parsed"
		? { ...editor.parsed, content: editor.content }
		: { ...editor.parsed, content: editor.content, value: undefined };
	if (!mcpDraftSerializable(editor.draft)) return { state: "unserializable", content: undefined, value: undefined };
	const value = mcpDraftValue(editor.draft);
	// 比较实际配置，不包含行 ID 等界面状态。没有修改时保留原文格式。
	const changed = mcpDraftChanged(mcpDraftValue(editor.baselineDraft), value);
	return { state: "parsed", content: changed ? `${JSON.stringify(value, null, 2)}\n` : editor.source, value };
}
