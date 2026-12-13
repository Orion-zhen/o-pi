import { parse, parseDocument } from "yaml";
import { isRecord } from "../../platform/record.ts";
import { extractFrontmatter } from "../../workspace/resources/frontmatter.ts";

export interface AgentFile {
	source: "pi" | "agents";
	file: string;
	content: string;
	link: boolean;
}

export function validNewProfileFile(file: string) {
	return !/[/\\:*?"<>|\p{Cc}]/u.test(file);
}

export interface AgentProfile {
	name: string;
	description: string;
	model?: string;
	tools: string[];
	projectContext: boolean;
	body: string;
}

export type AgentInstructions = Pick<AgentProfile, "body" | "projectContext">;

export interface AgentDocument {
	text: string;
	header: string;
	tail: string;
	fields: AgentProfile;
}

export function parseAgentDocument(text: string, warn?: (message: string) => void): AgentDocument {
	const { yamlString: header, body: tail } = extractFrontmatter(text);
	if (header === null) throw new Error("预设缺少 frontmatter。");
	const frontmatter: unknown = parse(header);
	if (!isRecord(frontmatter)) throw new Error("frontmatter must be an object.");
	const { "project-context": projectContext = true } = frontmatter;
	if (typeof projectContext !== "boolean") throw new Error("project-context must be a boolean.");
	for (const key of Object.keys(frontmatter)) {
		if (!["name", "description", "model", "tools", "project-context"].includes(key)) warn?.(`ignored unknown frontmatter field "${key}"`);
	}
	const tools = parseTools(frontmatter.tools);
	const { model } = frontmatter;
	if (model !== undefined && (typeof model !== "string" || !model.trim())) throw new Error("model must be a non-empty string.");
	const fields = {
		name: requireString(frontmatter.name, "name"),
		description: requireString(frontmatter.description, "description"),
		...(model !== undefined ? { model: model.trim() } : {}),
		tools, projectContext, body: tail.replace(/^\n/, "").replace(/\n$/, ""),
	};
	return { text, header, tail, fields };
}

export function newAgentDocument(): AgentDocument {
	const header = "name:\ndescription:\ntools:";
	return {
		text: `---\n${header}\n---\n`, header, tail: "\n",
		fields: { name: "", description: "", tools: [], projectContext: true, body: "" },
	};
}

export function updateAgentDocument(document: AgentDocument, fields: AgentProfile) {
	const { text, fields: base } = document;
	const keys = (["name", "description", "model"] as const).filter(key => fields[key] !== base[key]);
	const toolsChanged = fields.tools.join(",") !== base.tools.join(",");
	const contextChanged = fields.projectContext !== base.projectContext;
	const headerChanged = keys.length || toolsChanged || contextChanged;
	if (!headerChanged && fields.body === base.body) return text;

	let { header, tail } = document;
	if (headerChanged) {
		const doc = parseDocument(header);
		for (const key of keys) {
			if (fields[key] === undefined) doc.delete(key);
			else doc.set(key, fields[key]);
		}
		if (toolsChanged) doc.set("tools", fields.tools.join(", ") || null);
		if (contextChanged) doc.set("project-context", fields.projectContext);
		header = doc.toString({ lineWidth: 0, nullStr: "" }).replace(/\n$/, "");
	}
	if (fields.body !== base.body) tail = fields.body ? `\n${fields.body}\n` : "\n";
	const prefix = text.startsWith("\uFEFF") ? "\uFEFF" : "";
	const value = `${prefix}---\n${header}\n---${tail}`;
	return text.includes("\r\n") ? value.replaceAll("\n", "\r\n") : value;
}

function parseTools(value: unknown): string[] {
	if (value === undefined) throw new Error("tools is required.");
	if (value === null || (typeof value === "string" && value.trim() === "")) return [];
	if (typeof value !== "string") throw new Error("tools must be a comma-separated string.");
	const tools = value.split(",").map((item) => item.trim());
	if (tools.includes("")) throw new Error("tools contains an empty name.");
	if (tools.includes("subagent")) throw new Error("tools must not include subagent.");
	if (tools.some((tool) => /\s/.test(tool))) throw new Error("tools contains an invalid name.");
	if (new Set(tools).size !== tools.length) throw new Error("tools must not contain duplicates.");
	return tools;
}

function requireString(value: unknown, field: string): string {
	if (typeof value === "string" && value.trim() !== "") return value.trim();
	throw new Error(`${field} is required.`);
}
