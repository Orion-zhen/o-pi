import { useState } from "react";
import sessionSchema from "../../../../../configs/schemas/session.schema.json" with { type: "json" };
import { configAt } from "../../../../harness/config/values.ts";
import { parseConfigDraft } from "@/forms/config-text.ts";
import type { SessionSnapshot } from "../../../../protocol/session-snapshot.ts";
import type { Query } from "../../../../protocol/queries.ts";
import type { ClientAction } from "../../../../protocol/actions.ts";
import type { Send } from "@/connection/connection.ts";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { ConfigRow } from "@/features/modules/field-control.tsx";
import { sessionGroups } from "@/features/modules/module-fields.ts";
import { displayField, moduleConfigFields } from "@/features/modules/module-schema.ts";
import { SourceEditor } from "@/forms/source-editor.tsx";
import { SettingsSection, SettingsSourceButton } from "@/forms/settings-controls.tsx";
import { useSettingsDraft } from "@/forms/drafts.tsx";

const fields = moduleConfigFields(sessionSchema);
const groups = sessionGroups.map(({ title, fields: items }) => ({
	title, fields: items.map(field => ({ ...field, schema: displayField(fields, field.path) })),
}));
type Changes = Extract<ClientAction, { action: "settings" }>["changes"];
type EditorState =
	| { kind: "form"; changes: Changes }
	| { kind: "loading" }
	| { kind: "file"; view: "source" | "form"; original: string | null; content: string };

const form: EditorState = { kind: "form", changes: {} };
function sourceEditor(original: string | null): EditorState {
	return { kind: "file", view: "source", original, content: original ?? "" };
}

export function AgentSettings({ snapshot, send, query, disabled }: {
	snapshot: Pick<SessionSnapshot, "settings" | "models" | "model"> | null;
	send: Send<Extract<ClientAction, { action: "saveSettingsFile" | "settings" }>>; query: Query; disabled: boolean;
}) {
	const [editor, setEditor] = useState<EditorState>(form);
	const changes = editor.kind === "form" ? editor.changes : {};
	const formDirty = Object.keys(changes).length > 0;
	const sourceDirty = editor.kind === "file" && editor.content !== (editor.original ?? "");
	const sourceError = sourceDirty ? parseConfigDraft(editor.content).error : "";
	const loading = editor.kind === "loading";
	const [error, setError] = useState("");
	const locked = useSettingsDraft("agent", {
		title: "会话行为", blocked: disabled,
		plan: !formDirty && !sourceDirty ? { state: "clean" } : sourceError ? { state: "invalid" } : { state: "ready", save: async () => {
			if (editor.kind === "file") await send({ action: "saveSettingsFile", original: editor.original, content: editor.content });
			else await send({ action: "settings", changes });
			setEditor(editor.kind === "file" && editor.view === "source" ? sourceEditor(editor.content) : form);
		} },
		discard: () => {
			setEditor(editor.kind === "file" && editor.view === "source" ? sourceEditor(editor.original) : form);
			setError("");
		},
	});
	if (editor.kind === "file" && editor.view === "source") return <div className="settings-module">
		<SettingsSection title="会话行为" source actions={<SettingsSourceButton file="session.jsonc" source disabled={locked || !!sourceError}
			onClick={() => setEditor(sourceDirty ? { ...editor, view: "form" } : form)} />}>
			<SourceEditor file="session.jsonc" label="设置 JSONC" value={editor.content} disabled={locked}
				onChange={content => setEditor({ ...editor, content })} />
			<Feedback message={sourceError} tone="error" />
		</SettingsSection>
	</div>;
	if (!snapshot) return <SettingsSection title="会话行为"><p className="settings-empty">会话设置暂不可用</p></SettingsSection>;
	const { settings, models, model: currentModel } = snapshot;
	const blocked = locked || sourceDirty || loading;
	const draft: Record<string, unknown> = changes;
	const valueAt = (path: string) => Object.hasOwn(draft, path) ? draft[path] : configAt(settings, path);
	const change = (path: keyof Changes, value: unknown) => {
		const next = { ...changes, [path]: value };
		if (value === configAt(settings, path)) delete next[path];
		setEditor({ kind: "form", changes: next });
		setError("");
	};
	const openConfig = async () => {
		if (editor.kind === "file") { setEditor({ ...editor, view: "source" }); return; }
		setEditor({ kind: "loading" }); setError("");
		try {
			setEditor(sourceEditor(await query({ query: "settingsFile" })));
		} catch (error) {
			setEditor(form);
			setError(error instanceof Error ? error.message : String(error));
		}
	};
	return <div className="settings-module">
		{groups.map(({ title, fields: items }, index) => <SettingsSection key={title} title={title} actions={index === 0 &&
			<SettingsSourceButton file="session.jsonc" disabled={loading || locked || formDirty} onClick={() => void openConfig()} />}>
			<div className="settings-fields">{items.map(field => <ConfigRow key={field.path} field={field} schema={field.schema}
				models={models} currentModel={currentModel} valueAt={valueAt} disabled={blocked} change={value => change(field.path, value)}
				reset={field.schema.nullable ? { defaultValue: null, apply: () => change(field.path, null) } : undefined} />)}</div>
		</SettingsSection>)}
		<Feedback compact message={error} tone="error" />
	</div>;
}
