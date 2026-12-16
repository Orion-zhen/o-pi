import { useCallback, useRef, useState } from "react";
import { AnimatePresence, useIsPresent } from "motion/react";
import { ChevronRight, Plus } from "lucide-react";
import { Trash2, Undo2 } from "lucide";
import { MorphIcon } from "morphicons/react";
import { parseAgentDocument } from "../../../../harness/context/resources/agent-profile.ts";
import type { ClientQueryResults, GlobalQuery, Query } from "../../../../protocol/queries.ts";
import type { ConfigCommand } from "@/connection/connection.ts";
import { ConfigDocument } from "@/forms/config-document.tsx";
import { useSettingsDraft, type DraftPlan } from "@/forms/drafts.tsx";
import { SettingsSection, SettingsSourceButton } from "@/forms/settings-controls.tsx";
import { SourceEditor } from "@/forms/source-editor.tsx";
import { Button } from "@/ui/button.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { Crossfade, InlineFade, Reveal } from "@/ui/motion/animated.tsx";
import { TransitionPanel } from "@/ui/motion/transition-panel.tsx";
import { editForm, formEditor, profileDraft, profileRows, sourceEditor, type ProfileDraft } from "./profile-draft.ts";
import { ProfileForm, type ProfileOptions } from "./profile-fields.tsx";
import "./profile-settings.css";

type Props = ProfileOptions & { send: ConfigCommand; disabled: boolean };

export function SubagentProfilesSettings({ query, ...props }: Props & { query: Query<GlobalQuery> }) {
	const load = useCallback(() => query({ query: "subagentProfiles" }), [query]);
	return <ConfigDocument title="代理预设" load={load}>
		{initial => <ProfileList initial={initial} {...props} />}
	</ConfigDocument>;
}

function ProfileList({ initial, ...props }: Props & { initial: ClientQueryResults["subagentProfiles"] }) {
	const [drafts, setDrafts] = useState(() => initial.files.map((file, id) => profileDraft(id, file)));
	const [open, setOpen] = useState<number | null>(null);
	const nextId = useRef(drafts.length);
	const add = () => {
		const id = nextId.current++;
		setDrafts(previous => [...previous, profileDraft(id, null)]);
		setOpen(id);
	};
	return <SettingsSection title="代理预设" actions={<Button size="sm" variant="outline" disabled={props.disabled} onClick={add}><Plus />添加预设</Button>}>
		<Feedback tone="warning" message={initial.warnings.join("\n")} />
		<div className="settings-fields"><AnimatePresence initial={false}>
			{!drafts.length && <Reveal key="empty"><p className="settings-empty py-3">暂无代理预设</p></Reveal>}
			{profileRows(drafts).map(row => <ProfileRow key={row.item.id} {...props} row={row}
				open={open === row.item.id} toggle={expanded => setOpen(expanded ? row.item.id : null)}
				update={next => setDrafts(previous => previous.flatMap(item => item.id === row.item.id ? next ?? [] : item))} />)}
		</AnimatePresence></div>
	</SettingsSection>;
}

function ProfileRow({ row, open, toggle, update, send, disabled, models, tools }: Props & {
	row: ReturnType<typeof profileRows>[number]; open: boolean; toggle: (expanded: boolean) => void; update: (next: ProfileDraft | null) => void;
}) {
	const { item, name, source, description, file, nameError, invalid, overridden } = row;
	const { id, original, editor, deleted } = item;
	const origin = source === "pi" ? ".pi" : ".agents";
	const present = useIsPresent();
	async function save() {
		const content = deleted ? null : editor.text;
		await send({ action: "saveSubagentProfile", source, file, original: original?.content ?? null, content });
		update(content === null ? null : {
			id, original: { source, file, content, link: false }, deleted: false,
			editor: editor.mode === "source" ? editor : formEditor(parseAgentDocument(content)),
		});
	}
	function plan(): DraftPlan {
		if (!present) return { state: "clean" };
		if (!deleted) {
			if (editor.text === original?.content) return { state: "clean" };
			if (invalid) return { state: "invalid" };
		}
		return { state: "ready", save };
	}
	const blocked = useSettingsDraft(`profile:${id}`, {
		title: `${origin} / ${file}`, blocked: disabled, plan: plan(),
		discard: () => update(original && profileDraft(id, original)),
	});
	const readOnly = blocked || !!original?.link;
	const deleteAction = deleted ? "撤销删除" : "删除预设";
	return <Reveal className="profile-row"><Collapsible open={open} onOpenChange={toggle}>
		<div className="profile-heading">
			<CollapsibleTrigger className="profile-summary disclosure-trigger" disabled={deleted} aria-label={`${open ? "收起" : "展开"} ${name}`}>
				<ChevronRight className="disclosure-chevron" aria-hidden="true" />
				<strong>{name}</strong><span className="settings-description">{description}</span>
			</CollapsibleTrigger>
			<code className="settings-description"><Crossfade value={overridden ? `${origin} · 已被 .pi 覆盖` : origin} /></code>
			<AnimatePresence initial={false} mode="popLayout">
				{deleted && <InlineFade key="deleted" className="settings-description">待删除</InlineFade>}
				{!deleted && invalid && !open && <InlineFade key="invalid" className="settings-warning">待修复</InlineFade>}
				{original?.link && <InlineFade key="link" className="settings-description">链接只读</InlineFade>}
				{open && <InlineFade key="source" className="profile-source-action">
					<SettingsSourceButton file={file} source={editor.mode !== "form"} disabled={blocked || editor.mode === "error"}
						onClick={() => update({ ...item, editor: editor.mode === "source" ? formEditor(editor) : sourceEditor(editor.text) })} />
				</InlineFade>}
			</AnimatePresence>
			{!original?.link && <IconButton label={`${deleteAction} ${name}`} tooltip={deleteAction}
				size="icon-sm" disabled={blocked} className={deleted ? undefined : "text-destructive hover:text-destructive"}
				onClick={() => { if (open) toggle(false); update(original && { ...item, original, deleted: !deleted }); }}>
				<MorphIcon icon={deleted ? Undo2 : Trash2} spring="smooth" size="1em" />
			</IconButton>}
		</div>
		<CollapsibleContent lazy><TransitionPanel activeIndex={editor.mode === "form" ? 0 : 1}>
			{editor.mode === "form" ? <ProfileForm fields={editor.fields} models={models} tools={tools} disabled={readOnly} autoFocus={!original}
				nameError={nameError} change={fields => update({ ...item, editor: editForm(editor, fields) })} />
				: <div className="profile-source">
					<Feedback tone="error" message={editor.mode === "error" ? editor.error : nameError} />
					<SourceEditor file={file} label="预设 Markdown" value={editor.text} disabled={readOnly} onChange={value => update({ ...item, editor: sourceEditor(value) })} />
				</div>}
		</TransitionPanel></CollapsibleContent>
	</Collapsible></Reveal>;
}
