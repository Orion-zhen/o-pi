import {
	newAgentDocument, parseAgentDocument, updateAgentDocument, validNewProfileFile, type AgentDocument, type AgentFile, type AgentProfile,
} from "../../../../harness/context/resources/agent-profile.ts";
import type { SaveSubagentProfileAction } from "../../../../protocol/actions.ts";

type Form = { mode: "form"; base: AgentDocument; text: string; fields: AgentProfile; error: string };
type Source = (AgentDocument & { mode: "source" }) | { mode: "error"; text: string; error: string };
type Editor = Form | Source;

export type ProfileDraft = { id: number; editor: Editor } & (
	| { original: AgentFile; deleted: boolean }
	| { original: null; deleted: false }
);

export function formEditor(base: AgentDocument): Form {
	return { mode: "form", text: base.text, fields: base.fields, base, error: "" };
}

function editorError(error: unknown) {
	if (!(error instanceof Error)) throw error;
	return error.message;
}

export function sourceEditor(text: string): Source {
	try { return { mode: "source", ...parseAgentDocument(text) }; }
	catch (error) { return { mode: "error", text, error: editorError(error) }; }
}

export function editForm(editor: Form, fields: AgentProfile): Form {
	try { return { ...editor, fields, text: updateAgentDocument(editor.base, fields), error: "" }; }
	catch (error) { return { ...editor, error: `修改未生效：${editorError(error)}` }; }
}

export function profileDraft(id: number, original: AgentFile | null): ProfileDraft {
	if (!original) return { id, original, deleted: false, editor: formEditor(newAgentDocument()) };
	const parsed = sourceEditor(original.content);
	const editor = parsed.mode === "error" ? parsed : formEditor(parsed);
	return { id, original, deleted: false, editor };
}

export function profileRows(drafts: ProfileDraft[]) {
	const files = new Set(drafts.flatMap(({ original }) => original?.source === "pi" ? [original.file] : []));
	const names = { pi: new Map<string, number>(), agents: new Map<string, number>() };
	const piNames = new Set<string>();
	const rows = drafts.map(item => {
		const { editor, original, deleted } = item;
		const fields = editor.mode === "error" ? undefined : editor.fields;
		const name = fields?.name.trim() ?? "";
		const description = fields?.description.trim() ?? "";
		const file = original?.file ?? `${name || "新预设"}.md`;
		const action = "saveSubagentProfile";
		const edit: SaveSubagentProfileAction = original
			? { action, source: original.source, file, original: original.content, content: deleted ? null : editor.text }
			: { action, source: "pi", file, original: null, content: editor.text };
		let nameError = "";
		if (!name) nameError = "请填写名称";
		else if (!original && !validNewProfileFile(file)) nameError = "名称包含文件名不支持的字符";
		else if (!original && files.has(file)) nameError = `文件 ${file} 已存在`;
		if (!deleted && !nameError) {
			const counts = names[edit.source];
			counts.set(name, (counts.get(name) ?? 0) + 1);
			if (edit.source === "pi" && description) piNames.add(name);
		}
		return { item, edit, name, description, nameError };
	});
	return rows.map(row => {
		const { item, edit: { source }, name } = row;
		const duplicate = (names[source].get(name) ?? 0) > 1;
		const nameError = row.nameError || (duplicate ? "预设名称重复" : "");
		const invalid = !!nameError || !row.description;
		const overridden = !item.deleted && source === "agents" && piNames.has(name);
		return { ...row, name: name || item.original?.file || "新预设", nameError, invalid, overridden };
	});
}
