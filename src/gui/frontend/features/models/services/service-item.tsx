import type { ModelServicesDocument } from "../../../../../protocol/config/model-services.ts";
import type { ChangeConfig } from "./service-draft.ts";
import type { DraftProvider } from "./model-settings.ts";
import { Feedback } from "@/ui/feedback.tsx";
import { ConfirmAction } from "@/ui/confirm-action.tsx";
import { Disclosure } from "@/ui/disclosure.tsx";
import { providerDefaults, type ServiceView } from "./settings-view.ts";
import { serviceFields, ServiceBoolean, ServiceChoice, ServiceText } from "./service-fields.tsx";
import { ClassifierCompat, ServiceCompat, ServiceThinkingFormat } from "./service-compat.tsx";
import { ServiceEntry, type EntryState } from "./service-entry.tsx";
import { ServiceModels } from "./service-models.tsx";
import { ServiceConnectionBadge } from "./service-connection-badge.tsx";
import { useServiceCatalog, type CatalogSession, type ServiceCatalogState } from "./use-service-catalog.ts";

interface FormProps {
	id: string;
	config: DraftProvider;
	view: ServiceView;
	disabled: boolean;
	apis: ModelServicesDocument["apis"];
	change: ChangeConfig;
}

export function ServiceItem({ open, setOpen, savedConfig, session, ...form }: FormProps & EntryState & {
	savedConfig: DraftProvider | undefined;
	session: CatalogSession | null;
}) {
	const { id, config, disabled, change } = form;
	const catalog = useServiceCatalog({ id, session, savedConfig, config, models: form.view.models, disabled: disabled || form.view.missing });
	const name = config.name || id;
	const address = config.baseUrl && URL.canParse(config.baseUrl) ? new URL(config.baseUrl).host : "";
	return <ServiceEntry kind="服务" id={id} open={open} setOpen={setOpen}
		collapsedError={form.view.error}
		summary={<>
			<strong className="service-summary-line">{name}{name !== id && <span>{id}</span>}</strong>
			<span className="service-summary-line">
				{address && <><span>{address}</span><span>·</span></>}
				<span>{config.api || "API 未设置"}</span>
			</span>
		</>}
		status={<ServiceConnectionBadge id={id} connection={catalog.connection} retry={catalog.retry} disabled={!catalog.canRetry} />}
		actions={<ConfirmAction label={`删除服务 ${id}`} disabled={disabled} confirm={() => change([], undefined)} />}>
		<ServiceForm {...form} catalog={catalog} />
	</ServiceEntry>;
}

function ServiceForm({ id, config, apis, disabled, catalog, change, view }: FormProps & { catalog: ServiceCatalogState }) {
	const field = serviceFields(config, providerDefaults(id), disabled, change);
	const { compat: settings, models } = view;
	const compat = { settings, disabled, change };
	return <div className="service-form">
		{view.missing && <Feedback message={view.error} tone="error" />}
		{catalog.reloadRequired && <span role="status" className="service-tag">待重载</span>}
		<div className="settings-fields">
			<ServiceText label="服务名称" {...field("name")} placeholder={id} />
			<ServiceText label="API 地址" {...field("baseUrl")} placeholder="继承 SDK，或填写服务地址" />
			<ServiceChoice label="API 协议" {...field("api")} options={apis.chat} placeholder="聊天模型协议" required />
			<ServiceText label="API Key" {...field("apiKey")} />
			<ServiceThinkingFormat {...compat} />
		</div>
		<ServiceCompat {...compat} />
		{models.some(model => model.type === "classifier" && model.systemOne) && <Disclosure className="service-disclosure" summary="分类兼容" lazy><div className="settings-fields">
			<ClassifierCompat own={config.compat} disabled={disabled} change={change} />
		</div></Disclosure>}
		<Disclosure className="service-disclosure" summary="请求设置" lazy><div className="settings-fields">
			<ServiceBoolean label="强制 Bearer 认证" {...field("authHeader")} />
		</div></Disclosure>
		<ServiceModels models={models} apis={apis} provider={config} catalog={catalog} disabled={disabled} change={change} />
	</div>;
}
