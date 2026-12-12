import { isRecord } from "../../../../harness/platform/record.ts";
import { DEFAULT_MCP_TIMEOUT_SECONDS, resolveExposureAlias } from "../../../../harness/tools/mcp/types.ts";
import { configDraftText } from "@/forms/config-text.ts";
import { equalConfigValues } from "../../../../harness/workspace/config/values.ts";
import { mcpDefaultRegistration, parseMcpConfig, type McpConfig } from "../../../shared/config/mcp-validation.ts";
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
		if (!isRecord(raw)) return [name, raw];
		const value = { ...raw };
		if (value.enabled === true) delete value.enabled;
		if (value.timeout === DEFAULT_MCP_TIMEOUT_SECONDS) delete value.timeout;
		if (resolveExposureAlias(value.exposure) === "codemode") delete value.exposure;
		if (value.type === "streamable-http" || value.type === undefined && typeof value.url === "string") value.type = "http";
		else if (value.type === undefined && typeof value.command === "string") value.type = "stdio";
		for (const field of ["cwd", "description"]) if (value[field] === "") delete value[field];
		if (Array.isArray(value.args) && !value.args.length) delete value.args;
		for (const field of ["env", "headers", "toolExposure", "oauth"]) {
			const entry = value[field];
			if (!isRecord(entry)) continue;
			const map = { ...entry };
			if (field === "oauth" && map.clientRegistration === mcpDefaultRegistration) delete map.clientRegistration;
			if (!Object.keys(map).length) delete value[field];
			// 工具通配规则按顺序匹配，不能像普通对象一样忽略键顺序。
			else value[field] = field === "toolExposure" ? Object.entries(map).map(([key, exposure]) => [key, resolveExposureAlias(exposure)]) : map;
		}
		return [name, value];
	})) };
}

/** 手写过源码时以该原文为基准，否则表单改回保存值后恢复文件原文。 */
export function mcpEditorContent(editor: McpEditor, saved: McpSource): string | undefined {
	if (editor.mode === "source") return editor.content;
	if (!mcpDraftSerializable(editor.draft)) return undefined;
	const baseline = !editor.sourceEdited && saved.parsed.state === "parsed"
		? { content: saved.content, value: saved.parsed.value }
		: { content: editor.source, value: mcpDraftValue(editor.baselineDraft) };
	const value = mcpDraftValue(editor.draft);
	if (equalConfigValues(comparableConfig(baseline.value), comparableConfig(value))) return baseline.content;
	return `${JSON.stringify(value, null, 2)}\n`;
}
