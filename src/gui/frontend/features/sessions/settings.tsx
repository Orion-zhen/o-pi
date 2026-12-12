import { parseModuleObject } from "../../../shared/config/module-jsonc.ts";
import { useId, useState } from "react";
import sessionSchema from "../../../../../agent/schemas/session.schema.json" with { type: "json" };
import type { GuiSnapshot } from "../../../shared/protocol/state.ts";
import type { Query } from "../../../shared/protocol/queries.ts";
import type { GuiAction } from "../../../shared/protocol/actions.ts";
import type { Send } from "@/connection/connection.ts";
import { Switch } from "@/ui/switch.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { moduleConfigFields } from "@/features/modules/module-schema.ts";
import { SettingsNumber } from "@/forms/number.tsx";
import { SourceEditor } from "@/forms/source-editor.tsx";
import { SettingsChoice, SettingsRow, SettingsSection, SettingsSourceButton } from "@/forms/settings-controls.tsx";
import { useSettingsDraft, useSettingsState } from "@/forms/drafts.tsx";

const fields = moduleConfigFields(sessionSchema);
const modes = { steering: "steering_mode", followUp: "follow_up_mode", cacheWarming: "cache_warming" };

function configError(content: string): string {
	try {
		parseModuleObject(content);
		return "";
	} catch (error) { return error instanceof Error ? error.message : String(error); }
}

type EditorState =
	| { kind: "form"; value?: GuiSnapshot["settings"] }
	| { kind: "loading" }
	| { kind: "file"; view: "source" | "form"; original: string; content: string };

export function AgentSettings({ settings: savedSettings, send, query, disabled }: {
	settings: GuiSnapshot["settings"];
	send: Send<Extract<GuiAction, { action: "saveSettingsFile" | "settings" }>>; query: Query; disabled: boolean;
}) {
	const controlId = useId();
	const [editor, setEditor] = useState<EditorState>({ kind: "form" });
	const settings = editor.kind === "form" ? editor.value ?? savedSettings : savedSettings;
	const formDirty = JSON.stringify(settings) !== JSON.stringify(savedSettings);
	const sourceDirty = editor.kind === "file" && editor.content !== editor.original;
	const sourceError = editor.kind === "file" && sourceDirty ? configError(editor.content) : "";
	const loading = editor.kind === "loading";
	const { saving } = useSettingsState();
	const [error, setError] = useState("");
	useSettingsDraft("agent", {
		title: "会话行为", blocked: disabled,
		plan: !formDirty && !sourceDirty ? { state: "clean" } : sourceError ? { state: "invalid" } : { state: "ready", save: async () => {
			if (editor.kind === "file") await send({ action: "saveSettingsFile", original: editor.original, content: editor.content });
			else await send({ action: "settings", ...settings });
			setEditor(editor.kind === "file" && editor.view === "source" ? { ...editor, original: editor.content } : { kind: "form" });
		} },
		discard: () => {
			setEditor(editor.kind === "file" && editor.view === "source" ? { ...editor, content: editor.original } : { kind: "form" });
			setError("");
		},
	});
	const blocked = disabled || saving || sourceDirty || loading;
	const change = (next: GuiSnapshot["settings"]) => {
		setEditor(JSON.stringify(next) === JSON.stringify(savedSettings) ? { kind: "form" } : { kind: "form", value: next });
		setError("");
	};
	const openConfig = async () => {
		if (editor.kind === "file") { setEditor({ ...editor, view: "source" }); return; }
		setEditor({ kind: "loading" }); setError("");
		try {
			const content = await query({ query: "settingsFile" });
			setEditor({ kind: "file", view: "source", original: content, content });
		} catch (error) {
			setEditor({ kind: "form" });
			setError(error instanceof Error ? error.message : String(error));
		}
	};
	const mode = (key: keyof typeof modes) => {
		const field = fields[modes[key]];
		if (!field?.title || !field.choices) throw new Error(`会话设置缺少选项: ${modes[key]}`);
		const { title, choices } = field;
		return <SettingsRow label={title} layout="choice">
			<SettingsChoice label={title} value={settings[key]} options={choices} disabled={blocked}
				change={(value) => change({ ...settings, [key]: value })} />
		</SettingsRow>;
	};
	const toggles = (items: readonly (readonly ["compaction" | "autoResize" | "blockImages", string])[]) =>
		items.map(([key, label]) => <SettingsRow key={key} label={label} htmlFor={`${controlId}-${key}`}>
			<Switch id={`${controlId}-${key}`} aria-label={label} checked={settings[key]} disabled={blocked}
				onCheckedChange={(checked) => change({ ...settings, [key]: checked })} />
		</SettingsRow>);
	return <div className="settings-module">
		{editor.kind === "file" && editor.view === "source" ? <SettingsSection title="会话行为" source actions={<SettingsSourceButton file="session.jsonc" source disabled={disabled || saving || !!sourceError}
			onClick={() => setEditor(sourceDirty ? { ...editor, view: "form" } : { kind: "form" })} />}>
			<SourceEditor file="session.jsonc" label="设置 JSONC" value={editor.content} disabled={disabled || saving}
				onChange={(content) => { setEditor({ ...editor, content }); setError(""); }} />
			<Feedback message={sourceError} tone="error" />
		</SettingsSection> : <>
			<SettingsSection title="消息队列" actions={<SettingsSourceButton file="session.jsonc" disabled={loading || disabled || saving || formDirty} onClick={() => void openConfig()} />}>
				<div className="settings-fields">{mode("steering")}{mode("followUp")}</div>
			</SettingsSection>
			<SettingsSection title="图片处理"><div className="settings-fields">{toggles([["autoResize", "自动缩放图片"], ["blockImages", "阻止图片发送"]])}</div></SettingsSection>
			<SettingsSection title="上下文压缩">
				<div className="settings-fields">
				{toggles([["compaction", "自动压缩"]])}
				{([["reserveTokens", "剩余空间阈值"], ["keepRecentTokens", "近期对话保留量"]] as const).map(([key, label]) =>
					<SettingsRow key={key} label={label}>
						<SettingsNumber label={label} value={settings[key]} min={0} max={Number.MAX_SAFE_INTEGER} step={1} unit="token" disabled={blocked}
							change={(value) => change({ ...settings, [key]: value })} />
					</SettingsRow>)}
				</div>
			</SettingsSection>
			<SettingsSection title="提示词缓存">
				<div className="settings-fields">{mode("cacheWarming")}</div>
			</SettingsSection>
		</>}
		<Feedback compact message={error} tone="error" />
	</div>;
}
