import { useCallback, useMemo, useState } from "react";
import { RotateCcw } from "lucide-react";
import { IconButton } from "@/ui/icon-button.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { editJsonc } from "@/forms/config-text.ts";
import { parseModuleDraft, configAt as at } from "./module-draft.ts";
import { compile } from "@earendil-works/pi-schema";
import { moduleConfigFields } from "./module-schema.ts";
import { isRecord } from "../../../../harness/platform/record.ts";
import { equalConfigValues } from "../../../../harness/workspace/config/values.ts";
import type { GuiModel } from "../../../shared/protocol/state.ts";
import type { Query, GlobalQuery } from "../../../shared/protocol/queries.ts";
import type { ModuleConfigDocument, ModuleConfigId } from "../../../shared/config/modules.ts";
import type { ConfigCommand } from "@/connection/connection.ts";
import { ConfigDocument } from "@/forms/config-document.tsx";
import { SourceEditor } from "@/forms/source-editor.tsx";
import { moduleGroups, type ConfigField } from "./module-fields.ts";
import { FieldControl } from "./field-control.tsx";
import { useTextConfigDraft } from "@/forms/use-text-config-draft.ts";
import { SettingsChoice, SettingsDisclosure, SettingsSection, SettingsRow, SettingsSourceButton } from "@/forms/settings-controls.tsx";
import { useSettingsDraft, useSettingsState } from "@/forms/drafts.tsx";
import { SearchProviderSettings } from "./search-provider-settings.tsx";
import { SearchApiKeyRow } from "./search-api-key-control.tsx";

interface Props {
	title: string; id: ModuleConfigId; query: Query<GlobalQuery>; send: ConfigCommand; disabled: boolean; models: GuiModel[]; currentModel: GuiModel | null;
}
export function ModuleSettings({ query, ...props }: Props) {
	const load = useCallback(() => query({ query: "moduleConfig", id: props.id }), [props.id, query]);
	return <ConfigDocument title={props.title} load={load}>{(initial) => <ModuleEditor {...props} query={query} initial={initial} />}</ConfigDocument>;
}

function ModuleEditor({ initial, title, id, query, send, disabled, models, currentModel }: Props & { initial: ModuleConfigDocument }) {
	const { defaults, schema } = initial;
	const editor = useTextConfigDraft(initial.content, "{}\n");
	const { document, draft } = editor;
	const { saving } = useSettingsState();
	const [source, setSource] = useState(false);
	const validator = useMemo(() => compile(schema), [schema]);
	const metadata = useMemo(() => moduleConfigFields(schema), [schema]);
	const saved = useMemo(() => parseModuleDraft(id, document.content, defaults, validator), [id, document.content, defaults, validator]);
	const parsed = useMemo(() => draft === document.content ? saved : parseModuleDraft(id, draft, defaults, validator), [id, draft, document.content, saved, defaults, validator]);
	const dirty = draft !== document.content && (editor.sourceEdited || !equalConfigValues(saved.value, parsed.value));
	useSettingsDraft(id, {
		title, blocked: disabled,
		plan: !dirty ? { state: "clean" } : parsed.error ? { state: "invalid" } : { state: "ready", save: async () => {
			await send({ action: "saveModuleConfig", id, original: document.original, content: draft });
			editor.markSaved();
		} },
		discard: editor.discard,
	});
	const blocked = disabled || saving;
	const validSource = parsed.state === "parsed" && parsed.schemaValid;
	const sourceButton = <SettingsSourceButton key="source" file={initial.path} source={source} disabled={blocked || source && !validSource} onClick={() => { if (!dirty) editor.discard(); setSource(!source); }} />;
	if (source || parsed.state === "invalid" || !dirty && !validSource) return <div className="settings-module">
		<SettingsSection key="main" title={title} actions={sourceButton} source={source}>
			<Feedback message={parsed.error} tone="error" />
			{source && <SourceEditor file={initial.path} label={`${id} 全局 JSONC`} value={draft} disabled={blocked} onChange={editor.changeSource} />}
		</SettingsSection>
	</div>;
	const valueAt = (path: string) => at(parsed.value, path);
	const changeFields = (changes: Record<string, unknown>) => {
		let next = draft;
		for (const [path, value] of Object.entries(changes)) next = editJsonc(next, path.split("."), value);
		editor.change(next);
	};
	const change = (path: string, value: unknown) => changeFields({ [path]: value });
	const displayField = (path: string) => {
		const schema = metadata[path];
		if (!schema?.title) throw new Error(`设置字段缺少 schema 标题: ${path}`);
		return { schema, label: schema.title };
	};
	const fields = (items: ConfigField[]) => <div className="settings-fields">{items.map((field) => {
		const { schema, label } = displayField(field.path);
		if (field.type === "searchProviders") return <SearchProviderSettings key={field.path} path={field.path} choices={schema.choices}
			valueAt={valueAt} defaultAt={(path) => at(defaults, path)} change={change} changeGroups={changeFields} disabled={blocked}
			renderDetails={(prefix) => fields(Object.keys(metadata)
				.filter((path) => path.startsWith(`${prefix}.`) && path !== `${prefix}.enabled`)
				.map((path) => ({ path })))} />;
		const defaultValue = at(defaults, field.path);
		const value = valueAt(field.path);
		const locked = blocked || (field.enabledBy !== undefined && valueAt(field.enabledBy) !== true);
		const row = { label, reset: { value, defaultValue, apply: () => change(field.path, undefined) }, disabled: locked };
		if (!field.type && schema.type === "string" && schema.choices && !schema.nullable && typeof value === "string") {
			return <SettingsRow key={field.path} {...row} layout="choice">
				<SettingsChoice label={label} value={value} options={schema.choices} disabled={locked} change={(next) => change(field.path, next)} />
			</SettingsRow>;
		}
		let options = schema.choices;
		let displayValue = value;
		let controlDisabled = locked;
		if (field.type === "profile") {
			const profiles = valueAt("profiles");
			if (!isRecord(profiles)) throw new Error("Discord 配置缺少 profiles");
			options = Object.keys(profiles).map((value) => ({ value, label: value }));
		} else if (field.type === "thinking") {
			const configuredModel = valueAt(field.path.replace(/[^.]+$/, "model"));
			const model = configuredModel === null ? currentModel : models.find((model) => `${model.provider}/${model.id}` === configuredModel);
			options = schema.choices?.filter(({ value }) => model?.thinking.levels.some((level) => level === value)) ?? [];
			displayValue = typeof value === "string" ? model?.thinking.resolved[value] ?? "" : "";
			controlDisabled ||= options.length === 0;
		}
		const control = <FieldControl field={field} label={label} schema={schema} value={displayValue} options={options} disabled={controlDisabled} models={models} change={(value) => change(field.path, value)} />;
		if (id === "webTools" && field.path.startsWith("websearch.") && field.path.endsWith(".api_key") && typeof value === "string") {
			return <SearchApiKeyRow key={field.path} {...row} config={value} query={query}>{control}</SearchApiKeyRow>;
		}
		return <SettingsRow key={field.path} {...row}
			layout={schema.type === "array" ? "wide" : field.type === "model" || schema.type === "string" && !options ? "fluid" : "inline"}>
			{control}
		</SettingsRow>;
	})}</div>;
	return <div className="settings-module">
		{moduleGroups[id].map((group, index) =>
			<SettingsSection key={index === 0 ? "main" : group.title} title={group.title} actions={<>
				{index === 0 && sourceButton}
				{group.fields.filter((field) => field.type === "searchProviders").map((field) => {
					const paths = [field.path, field.path.replace(/primary_providers$/, "auxiliary_providers")];
					const changed = paths.some((path) => !equalConfigValues(valueAt(path), at(defaults, path)));
					return changed && <IconButton key={field.path} label={`重置${displayField(field.path).label}`} tooltip="恢复默认分组和顺序" size="icon-sm"
						disabled={blocked}
						onClick={() => changeFields(Object.fromEntries(paths.map((path) => [path, undefined])))}><RotateCcw /></IconButton>;
				})}
			</>}>
				{fields(group.fields)}
				{index === 0 && !parsed.schemaValid && <Feedback message={parsed.error} tone="error" />}
				{id === "approvalGate" && index === 0 && <Feedback tone="warning" message={valueAt("enabled") === false ? "权限审批已关闭。" : valueAt("ui.non_interactive") === "allow" ? "非交互操作将直接放行。" : ""} />}
				{id === "discordPresence" && index === 0 && <Feedback tone="warning" message={valueAt("enabled") === true && valueAt("profile") === "detailed" ? "将向 Discord 展示项目名和文件名。" : ""} />}
				{group.disclosure && <SettingsDisclosure title={group.disclosure.title}>{fields(group.disclosure.fields)}</SettingsDisclosure>}
			</SettingsSection>)}
	</div>;
}
