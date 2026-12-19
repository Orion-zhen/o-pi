import type { ChangeConfig } from "./service-draft.ts";
import type { ConfigObject } from "../../../../../harness/models/config/document.ts";
import type { DraftProvider } from "./model-settings.ts";
import { ConfirmAction } from "@/ui/confirm-action.tsx";
import { Disclosure } from "@/ui/disclosure.tsx";
import { serviceCompatSettings } from "./compat-settings.ts";
import { providerDefaults } from "./settings-view.ts";
import { serviceFields, ServiceBoolean, ServiceChoice, ServiceText } from "./service-fields.tsx";
import { ServiceCompat, ServiceThinkingFormat } from "./service-compat.tsx";
import { ServiceEntry, type EntryState } from "./service-entry.tsx";
import { ServiceModels } from "./service-models.tsx";
import { ServiceConnectionBadge } from "./service-connection-badge.tsx";
import { useServiceCatalog, type CatalogSession, type ServiceCatalogState } from "./use-service-catalog.ts";

interface FormProps {
	id: string;
	config: DraftProvider;
	disabled: boolean;
	apis: readonly string[];
	change: ChangeConfig;
}

export function ServiceItem({ open, setOpen, savedConfig, session, ...form }: FormProps & EntryState & {
	savedConfig: ConfigObject | undefined;
	session: CatalogSession | null;
}) {
	const { id, config, disabled, change } = form;
	const catalog = useServiceCatalog({ id, session, savedConfig, config, disabled });
	const name = config.name || id;
	const address = config.baseUrl && URL.canParse(config.baseUrl) ? new URL(config.baseUrl).host : "";
	return <ServiceEntry kind="服务" id={id} open={open} setOpen={setOpen}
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

function ServiceForm({ id, config, apis, disabled, catalog, change }: FormProps & { catalog: ServiceCatalogState }) {
	const field = serviceFields(config, providerDefaults(id), disabled, change);
	const compat = { settings: serviceCompatSettings(id, config), disabled, change };
	return <div className="service-form">
		{catalog.reloadRequired && <span role="status" className="service-tag">待重载</span>}
		<div className="settings-fields">
			<ServiceText label="服务名称" {...field("name")} placeholder={id} />
			<ServiceText label="API 地址" {...field("baseUrl")} placeholder="继承 SDK，或填写服务地址" />
			<ServiceChoice label="API 协议" {...field("api")} options={apis} placeholder="选择 API 协议" required />
			<ServiceText label="API Key" {...field("apiKey")} />
			<ServiceThinkingFormat {...compat} />
		</div>
		<ServiceCompat {...compat} />
		<Disclosure className="service-disclosure" summary="请求设置" lazy><div className="settings-fields">
			<ServiceBoolean label="强制 Bearer 认证" {...field("authHeader")} />
		</div></Disclosure>
		<ServiceModels providerId={id} provider={config} catalog={catalog} disabled={disabled} change={change} />
	</div>;
}
