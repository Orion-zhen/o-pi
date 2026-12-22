import { editJsonc } from "@/forms/config-text.ts";
import { useCallback, useMemo, useState } from "react";
import { AnimatePresence } from "motion/react";
import type { Query } from "../../../../../protocol/queries.ts";
import { parseServiceDraft, serviceDraftChanged, type ChangeConfig } from "./service-draft.ts";
import { emptyModelsDocument } from "../../../../../harness/models/config/document.ts";
import { createModelsValidator } from "../../../../../harness/models/config/validation.ts";
import { ConfigDocument, type ConfigProps, type EditorProps } from "@/forms/config-document.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { SourceEditor } from "@/forms/source-editor.tsx";
import { SettingsHeading, SettingsSourceButton } from "@/forms/settings-controls.tsx";
import { useTextConfigDraft } from "@/forms/use-text-config-draft.ts";
import { useSettingsDraft } from "@/forms/drafts.tsx";
import { useServiceList } from "./add-service-item.tsx";
import { useRemote } from "@/connection/use-remote.ts";
import { serviceViews } from "./settings-view.ts";
import type { DraftProvider } from "./model-settings.ts";
import { ServiceItem } from "./service-item.tsx";
import { CostResetContext } from "./service-cost.tsx";
import type { CatalogSession } from "./use-service-catalog.ts";
import "./model-services.css";

type ServiceProps = ConfigProps & { session: CatalogSession | null };

export function ModelServicesSettings({ globalQuery, ...props }: ServiceProps & { globalQuery: Query<{ query: "modelServices" }> }) {
	const load = useCallback(() => globalQuery({ query: "modelServices" }), [globalQuery]);
	return <ConfigDocument title="模型服务" load={load}>{(initial) => <ModelServicesEditor settings={props} initial={initial} />}</ConfigDocument>;
}

function ModelServicesEditor({ initial, settings: { send, disabled, session } }: EditorProps<"modelServices", ServiceProps>) {
	const validate = useMemo(() => createModelsValidator(initial.schema), [initial.schema]);
	const editor = useTextConfigDraft(initial.content, emptyModelsDocument, {
		parse: useCallback((text) => parseServiceDraft(text, validate), [validate]),
		changed: serviceDraftChanged, emptyAsTemplate: true,
		save: (original, content) => send({ action: "saveModelServices", original, content }),
	});
	const { draft, saved, parsed, dirty, plan } = editor;
	const invalid = !parsed.value;
	const [sourceView, setSource] = useState(invalid);
	const [resetKey, setResetKey] = useState(0);

	function discard() {
		editor.discard();
		setResetKey((key) => key + 1);
		if (!saved.value) setSource(true);
		list.close();
	}
	function toggleSource() {
		if (!dirty) editor.discard();
		setSource(!sourceView);
		list.close();
	}
	const edit: ChangeConfig = (path, value) => editor.change((current) => editJsonc(current, path, value));
	const query = session?.query;
	const loadProtocols = useCallback(async () => query?.({ query: "modelServiceProtocols" }),
		[query, session?.snapshot.sessionId, session?.snapshot.modelServicesRevision]);
	const { result } = useRemote(loadProtocols, !!session);
	const protocols = result.state === "ready" ? result.value : undefined;
	// 只有通过 schema 校验的源码能进入表单。此后表单只会产生已知字段的编辑中间态。
	const providers: Record<string, DraftProvider> = sourceView ? {} : parsed.document?.providers ?? {};
	const { services, error } = serviceViews(providers, parsed.issues, initial.sdk, protocols);
	const incomplete = services.some(({ view }) => view.error);
	const blocked = useSettingsDraft("modelServices", { title: "模型服务", blocked: disabled, discard,
		plan: incomplete && dirty ? { state: "invalid" } : plan });
	const list = useServiceList("服务", {
		disabled: blocked,
		prepare: id => Object.hasOwn(providers, id) ? undefined : () => {
			edit(["providers", id], {});
			return id;
		},
	});

	return <section className="settings-module" aria-label="模型服务">
		<SettingsHeading title="模型服务">
			{!sourceView && list.button}
			<SettingsSourceButton file={initial.path} source={sourceView} disabled={blocked || sourceView && invalid} onClick={toggleSource} />
		</SettingsHeading>
		<div className="settings-section">
			{sourceView ? <SourceEditor file={initial.path} label="模型服务 JSON" value={draft} disabled={blocked} onChange={editor.changeSource} /> : <>
				{list.form}
				<CostResetContext value={resetKey}><div className="model-service-list"><AnimatePresence initial={false}>
					{services.map(({ id, config, view }) => <ServiceItem key={id} id={id} config={config} view={view} disabled={blocked}
						{...list.entry(id)}
						savedConfig={saved.value?.providers[id]} session={session} apis={initial.apis}
						change={(path, value) => edit(["providers", id, ...path], value)} />)}
				</AnimatePresence></div></CostResetContext>
				<Feedback message={!services.length && !list.adding ? "暂无服务" : ""} />
			</>}
			<Feedback message={sourceView ? parsed.error : error} tone="error" />
		</div>
	</section>;
}
