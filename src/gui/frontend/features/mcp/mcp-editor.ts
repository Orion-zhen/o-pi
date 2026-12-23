import { isRecord } from "../../../../harness/platform/record.ts";
import { DEFAULT_MCP_TIMEOUT_SECONDS, resolveExposureAlias } from "../../../../harness/tools/mcp/types.ts";
import { configDraftText } from "@/forms/config-text.ts";
import { equalConfigValues } from "../../../../harness/config/values.ts";
import { mcpDefaultRegistration, parseMcpConfig, validateMcpConfig, type McpConfig } from "../../../../harness/tools/mcp/editor.ts";
import { analyzeMcpDraft, createMcpDraft, remoteMcpTransport, type McpDraft } from "./mcp-draft.ts";

type McpDocument = { content: string; value: McpConfig };
type ParsedMcp = { state: "parsed"; value: McpConfig } | { state: "invalid"; message: string };
type McpEditor = { sourceEdited: boolean } & (
	| { mode: "source"; content: string; parsed: ParsedMcp }
	| { mode: "form"; draft: McpDraft; baselineDraft: McpDraft; source: McpDocument }
);

type McpSource = Extract<McpEditor, { mode: "source" }>;

export function savedMcpSource(original: string | null): McpSource {
	const { content, formText } = configDraftText(original, "{}");
	return { ...readMcpSource(formText), content };
}

export function parsedMcpSource({ content, value }: McpDocument, sourceEdited = false): McpSource {
	return { mode: "source", content, parsed: { state: "parsed", value }, sourceEdited };
}

export function readMcpSource(content: string, sourceEdited = false): McpSource {
	try {
		return parsedMcpSource({ content, value: parseMcpConfig(content) }, sourceEdited);
	} catch (error) {
		// 损坏配置保留原文，交给 JSON 编辑器修复。
		return { mode: "source", content, parsed: { state: "invalid", message: error instanceof Error ? error.message : String(error) }, sourceEdited };
	}
}

export function mcpForm(source: McpSource, previous?: McpDraft): McpEditor {
	if (source.parsed.state === "invalid") return source;
	const draft = createMcpDraft(source.parsed.value, previous);
	return { mode: "form", draft, baselineDraft: draft, source: { content: source.content, value: source.parsed.value }, sourceEdited: source.sourceEdited };
}

export function discardMcpEditor(saved: McpSource, editor: McpEditor): McpEditor {
	if (editor.mode === "source") return saved;
	if (saved.content === editor.source.content) return { ...editor, draft: editor.baselineDraft, sourceEdited: false };
	return mcpForm(saved, editor.baselineDraft);
}

function comparableConfig({ mcpServers, ...root }: McpConfig): unknown {
	return { ...root, mcpServers: Object.fromEntries(Object.entries(mcpServers ?? {}).map(([name, raw]) => {
		if (!isRecord(raw)) return [name, raw];
		const value = { ...raw };
		if (value.enabled === true) delete value.enabled;
		if (value.timeout === DEFAULT_MCP_TIMEOUT_SECONDS) delete value.timeout;
		if (resolveExposureAlias(value.exposure) === "codemode") delete value.exposure;
		if (remoteMcpTransport(value)) value.type = "http";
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
export function analyzeMcpEditor(editor: McpEditor, saved: McpSource) {
	if (editor.mode === "source") {
		const { content, parsed } = editor;
		const errors = parsed.state === "parsed" ? validateMcpConfig(parsed.value) : [parsed.message];
		const write = parsed.state === "parsed" && !errors.length ? { content, value: parsed.value } : undefined;
		return { content, write, errors, servers: [] };
	}
	const { servers, value, errors, valid } = analyzeMcpDraft(editor.draft);
	if (!value) return { content: undefined, write: undefined, errors, servers };
	const baseline = !editor.sourceEdited && saved.parsed.state === "parsed"
		? { content: saved.content, value: saved.parsed.value } : editor.source;
	const source = equalConfigValues(comparableConfig(baseline.value), comparableConfig(value))
		? baseline : { content: `${JSON.stringify(value, null, 2)}\n`, value };
	return { content: source.content, write: valid ? source : undefined, errors, servers };
}
