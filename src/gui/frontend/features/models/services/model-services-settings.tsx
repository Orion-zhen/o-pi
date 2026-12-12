import { editJsonc } from "@/forms/config-text.ts";
import { useCallback, useMemo, useRef, useState } from "react";
import { AnimatePresence } from "motion/react";
import { Plus } from "lucide-react";
import type { Query } from "../../../../../harness/runtime/presentation/protocol/queries.ts";
import { parseServiceDraft, serviceDraftChanged, type ChangeConfig } from "./service-draft.ts";
import { emptyModelsDocument } from "../../../../../harness/models/config/document.ts";
import { createModelsValidator } from "../../../../../harness/models/config/validation.ts";
import type { ConfigCommand } from "@/connection/connection.ts";
import type { ModelServicesDocument } from "../../../../../harness/runtime/presentation/config/model-services.ts";
import { ConfigDocument } from "@/forms/config-document.tsx";
import { Button } from "@/ui/button.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { SourceEditor } from "@/forms/source-editor.tsx";
import { Reveal } from "@/ui/motion/animated.tsx";
import { SettingsHeading, SettingsSourceButton } from "@/forms/settings-controls.tsx";
import { useTextConfigDraft } from "@/forms/use-text-config-draft.ts";
import { useSettingsDraft } from "@/forms/drafts.tsx";
import { AddServiceItem } from "./add-service-item.tsx";
import type { DraftProvider } from "./model-settings.ts";
import { ServiceItem } from "./service-item.tsx";
import { CostResetContext } from "./service-cost.tsx";
import type { CatalogSession } from "./use-service-catalog.ts";
import "./model-services.css";

interface Props {
	globalQuery: Query<{ query: "modelServices" }>;
	session: CatalogSession | null;
	send: ConfigCommand;
	disabled: boolean;
}
export function ModelServicesSettings({ globalQuery, ...props }: Props) {
	const load = useCallback(() => globalQuery({ query: "modelServices" }), [globalQuery]);
	return <ConfigDocument title="模型服务" load={load}>{(initial) => <ModelServicesEditor {...props} initial={initial} />}</ConfigDocument>;
}

function ModelServicesEditor({ initial, send, disabled, session }: Omit<Props, "globalQuery"> & { initial: ModelServicesDocument }) {
	const editor = useTextConfigDraft(initial.content, emptyModelsDocument);
	const { document, draft } = editor;
	const [adding, setAdding] = useState(false);
	const addButton = useRef<HTMLButtonElement>(null);
	const cancel = () => { setAdding(false); addButton.current?.focus(); };
	const [expanded, setExpanded] = useState<string>();
	const validate = useMemo(() => createModelsValidator(initial.schema), [initial.schema]);
	const saved = useMemo(() => parseServiceDraft(document.formText, validate), [document.formText, validate]);
	const parsed = useMemo(() => draft === document.content ? saved : parseServiceDraft(draft, validate), [draft, document.content, saved, validate]);
	const dirty = useMemo(() => draft !== document.content
		&& (editor.sourceEdited || serviceDraftChanged(saved.value, parsed.value)), [document, draft, editor.sourceEdited, saved, parsed.value]);
	const invalid = !parsed.value;
	const [sourceView, setSource] = useState(invalid);
	const [resetKey, setResetKey] = useState(0);

	async function save() {
		await send({ action: "saveModelServices", original: document.original, content: draft });
		editor.markSaved();
	}
	function discard() {
		editor.discard();
		setResetKey((key) => key + 1);
		if (!saved.value) setSource(true);
		setAdding(false);
	}
	function toggleSource() {
		if (!dirty) editor.discard();
		setSource(!sourceView);
		setAdding(false);
	}
	const edit: ChangeConfig = (path, value) => editor.change((current) => editJsonc(current, path, value));
	function addService(id: string) {
		edit(["providers", id], { baseUrl: "", api: "" });
		setExpanded(id);
		setAdding(false);
	}
	const blocked = useSettingsDraft("modelServices", {
		title: "模型服务", blocked: disabled,
		plan: !dirty ? { state: "clean" } : invalid ? { state: "invalid" } : { state: "ready", save }, discard,
	});
	// 只有通过校验的源码能进入表单。此后表单只会产生已知字段的编辑中间态。
	const providers: Record<string, DraftProvider> = sourceView ? {} : parsed.document?.providers ?? {};
	const services = Object.entries(providers);

	return <section className="settings-module" aria-label="模型服务">
		<SettingsHeading title="模型服务">
			{!sourceView && <Button ref={addButton} variant="outline" size="sm" disabled={blocked} aria-expanded={adding} onClick={() => setAdding(!adding)}><Plus />添加服务</Button>}
			<SettingsSourceButton file={initial.path} source={sourceView} disabled={blocked || sourceView && invalid} onClick={toggleSource} />
		</SettingsHeading>
		<div className="settings-section">
			{sourceView ? <SourceEditor file={initial.path} label="模型服务 JSON" value={draft} disabled={blocked} onChange={editor.changeSource} /> : <>
				<AnimatePresence initial={false}>{adding && <Reveal key="add">
					<AddServiceItem label="服务 ID" existing={Object.keys(providers)} disabled={blocked} cancel={cancel} add={addService} />
				</Reveal>}</AnimatePresence>
				<CostResetContext value={resetKey}><div className="model-service-list"><AnimatePresence initial={false}>
					{services.map(([id, config]) => <ServiceItem key={id} id={id} config={config} disabled={blocked}
						open={expanded === id} setOpen={(open) => setExpanded(open ? id : undefined)}
						savedConfig={saved.document?.providers[id]} session={session} apis={initial.apis}
						change={(path, value) => edit(["providers", id, ...path], value)} />)}
				</AnimatePresence></div></CostResetContext>
				<Feedback message={!services.length && !adding ? "暂无服务" : ""} />
			</>}
			<Feedback message={parsed.error} tone="error" />
		</div>
	</section>;
}
