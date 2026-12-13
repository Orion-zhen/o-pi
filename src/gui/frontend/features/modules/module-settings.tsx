import { useCallback, useMemo, useState } from "react";
import { RotateCcw } from "lucide-react";
import { IconButton } from "@/ui/icon-button.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { editJsonc } from "@/forms/config-text.ts";
import { parseModuleDraft } from "./module-draft.ts";
import { compile } from "@earendil-works/pi-schema";
import { displayField, moduleConfigFields } from "./module-schema.ts";
import { Input } from "@/ui/input.tsx";
import { configAt as at, equalConfigValues } from "../../../../harness/config/values.ts";
import type { ModelInfo, SessionSnapshot } from "../../../../protocol/session-snapshot.ts";
import type { Query, GlobalQuery } from "../../../../protocol/queries.ts";
import type { ModuleConfigDocument, ModuleConfigId } from "../../../../protocol/config/modules.ts";
import type { ConfigCommand } from "@/connection/connection.ts";
import { ConfigDocument } from "@/forms/config-document.tsx";
import { SourceEditor } from "@/forms/source-editor.tsx";
import { moduleGroups, type ConfigField } from "./module-fields.ts";
import { ConfigRow } from "./field-control.tsx";
import { DefaultToolsRow } from "./default-tools-row.tsx";
import { useTextConfigDraft } from "@/forms/use-text-config-draft.ts";
import { SettingsDisclosure, SettingsSection, SettingsSourceButton } from "@/forms/settings-controls.tsx";
import { useSettingsDraft } from "@/forms/drafts.tsx";
import { SearchProviderSettings } from "./search-provider-settings.tsx";
import { AvailabilityRow } from "./availability-row.tsx";

interface Props {
	title: string; id: ModuleConfigId; query: Query<GlobalQuery>; send: ConfigCommand; disabled: boolean;
	models: ModelInfo[]; currentModel: ModelInfo | null; tools?: SessionSnapshot["tools"];
}
export function ModuleSettings({ query, ...props }: Props) {
	const load = useCallback(() => query({ query: "moduleConfig", id: props.id }), [props.id, query]);
	return <ConfigDocument title={props.title} load={load}>{(initial) => <ModuleEditor {...props} query={query} initial={initial} />}</ConfigDocument>;
}

function ModuleEditor({ initial, title, id, query, send, disabled, models, currentModel, tools = [] }: Props & { initial: ModuleConfigDocument }) {
	const { defaults, schema } = initial;
	const editor = useTextConfigDraft(initial.content, "{}\n");
	const { document, draft } = editor;
	const [source, setSource] = useState(false);
	const validator = useMemo(() => compile(schema), [schema]);
	const metadata = useMemo(() => moduleConfigFields(schema), [schema]);
	const saved = useMemo(() => parseModuleDraft(id, document.content, defaults, validator), [id, document.content, defaults, validator]);
	const parsed = useMemo(() => draft === document.content ? saved : parseModuleDraft(id, draft, defaults, validator), [id, draft, document.content, saved, defaults, validator]);
	const dirty = draft !== document.content && (editor.sourceEdited || !equalConfigValues(saved.value, parsed.value));
	const blocked = useSettingsDraft(id, {
		title, blocked: disabled,
		plan: !dirty ? { state: "clean" } : parsed.error ? { state: "invalid" } : { state: "ready", save: async () => {
			await send({ action: "saveModuleConfig", id, original: document.original, content: draft });
			editor.markSaved();
		} },
		discard: editor.discard,
	});
	const canShowForm = parsed.state === "parsed" && parsed.schemaValid;
	const sourceButton = <SettingsSourceButton key="source" file={initial.path} source={source} disabled={blocked || source && !canShowForm} onClick={() => { if (!dirty) editor.discard(); setSource(!source); }} />;
	if (source || parsed.state === "invalid" || !dirty && !canShowForm) return <div className="settings-module">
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
	const fields = (items: ConfigField[]) => <div className="settings-fields">{items.map((field) => {
		const schema = displayField(metadata, field.path);
		if (field.type === "searchProviders") return <SearchProviderSettings key={field.path} path={field.path} choices={schema.choices}
			valueAt={valueAt} defaultAt={(path) => at(defaults, path)} change={change} changeGroups={changeFields} disabled={blocked}
			renderDetails={(prefix) => fields(Object.keys(metadata)
				.filter((path) => path.startsWith(`${prefix}.`) && path !== `${prefix}.enabled`)
				.map((path) => ({ path })))} />;
		const defaultValue = at(defaults, field.path);
		const value = valueAt(field.path);
		const locked = blocked || (field.enabledBy !== undefined && valueAt(field.enabledBy) !== true);
		if (field.type === "defaultTools") return <DefaultToolsRow key={field.path} label={schema.title} tools={tools} disabled={locked}
			value={value} defaultValue={defaultValue} change={value => change(field.path, value)} />;
		const reset = { defaultValue, apply: () => change(field.path, undefined) };
		const bash = id === "shellTools" && field.path === "bash_path";
		const apiKey = id === "webTools" && field.path.startsWith("websearch.") && field.path.endsWith(".api_key");
		if ((bash || apiKey) && (typeof value === "string" || value === null)) {
			const config = value ?? "";
			return <AvailabilityRow key={field.path} label={schema.title} reset={{ value, ...reset }} disabled={locked}
				check={bash ? "bashAvailable" : "searchApiKeyAvailable"} config={config} query={query}>
				<Input aria-label={schema.title} value={config} disabled={locked}
					onChange={({ target }) => change(field.path, bash && !target.value ? null : target.value)} />
			</AvailabilityRow>;
		}
		return <ConfigRow key={field.path} field={field} schema={schema} valueAt={valueAt} disabled={locked} reset={reset}
			models={models} currentModel={currentModel} change={value => change(field.path, value)} />;
	})}</div>;
	return <div className="settings-module">
		{moduleGroups[id].map((group, index) =>
			<SettingsSection key={index === 0 ? "main" : group.title} title={group.title} actions={<>
				{index === 0 && sourceButton}
				{group.fields.filter((field) => field.type === "searchProviders").map((field) => {
					const paths = [field.path, field.path.replace(/primary_providers$/, "auxiliary_providers")];
					const changed = paths.some((path) => !equalConfigValues(valueAt(path), at(defaults, path)));
					return changed && <IconButton key={field.path} label={`重置${displayField(metadata, field.path).title}`} tooltip="恢复默认分组和顺序" size="icon-sm"
						disabled={blocked}
						onClick={() => changeFields(Object.fromEntries(paths.map((path) => [path, undefined])))}><RotateCcw /></IconButton>;
				})}
			</>}>
				{fields(group.fields)}
				{index === 0 && parsed.formError && <Feedback message={parsed.formError} tone="error" />}
				{id === "approvalGate" && index === 0 && <Feedback tone="warning" message={valueAt("enabled") === false ? "权限审批已关闭。" : ""} />}
				{id === "discordPresence" && index === 0 && <Feedback tone="warning" message={valueAt("enabled") === true && valueAt("profile") === "detailed" ? "将向 Discord 展示项目名和文件名。" : ""} />}
				{group.disclosure && <SettingsDisclosure title={group.disclosure.title}>{fields(group.disclosure.fields)}</SettingsDisclosure>}
			</SettingsSection>)}
	</div>;
}
