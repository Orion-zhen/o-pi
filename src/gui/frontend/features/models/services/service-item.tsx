import { ChevronRight } from "lucide-react";
import type { ChangeConfig } from "./service-draft.ts";
import type { ConfigObject } from "../../../../../harness/models/config/document.ts";
import type { DraftProvider } from "./model-settings.ts";
import { Button } from "@/ui/button.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible.tsx";
import { ConfirmAction } from "@/ui/confirm-action.tsx";
import { Reveal } from "@/ui/motion/animated.tsx";
import { Disclosure } from "@/ui/disclosure.tsx";
import { serviceCompatSettings } from "./compat-settings.ts";
import { ServiceBoolean, ServiceChoice, ServiceText } from "./service-fields.tsx";
import { ServiceCompat } from "./service-compat.tsx";
import { ServiceThinkingFormat } from "./service-thinking-format.tsx";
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

export function ServiceItem({ open, setOpen, savedConfig, session, ...form }: FormProps & {
	open: boolean;
	setOpen: (open: boolean) => void;
	savedConfig: ConfigObject | undefined;
	session: CatalogSession | null;
}) {
	const { id, config, disabled, change } = form;
	const catalog = useServiceCatalog({ id, session, savedConfig, config, disabled });
	const name = config.name || id;
	const address = config.baseUrl && URL.canParse(config.baseUrl) ? new URL(config.baseUrl).host : "";

	return <Reveal><Collapsible open={open} onOpenChange={setOpen} asChild>
		<article className="model-service" aria-label={`模型服务 ${id}`}>
			<div className="service-item-heading">
				<CollapsibleTrigger className="service-summary" aria-label={`编辑服务 ${id}`}>
					<strong className="service-summary-line">{name}{name !== id && <span>{id}</span>}</strong>
					<span className="service-summary-line">
						{address && <><span>{address}</span><span>·</span></>}
						<span>{config.api || "API 未设置"}</span>
					</span>
				</CollapsibleTrigger>
				<ServiceConnectionBadge id={id} connection={catalog.connection} retry={catalog.retry}
					disabled={!catalog.canRetry} />
				<div className="service-item-actions">
					<ConfirmAction label={`删除服务 ${id}`} disabled={disabled} confirm={() => change([], undefined)} />
					<CollapsibleTrigger className="disclosure-trigger" asChild>
						<Button variant="ghost" size="icon-sm" aria-label={`${open ? "收起" : "展开"}服务 ${id}`}>
							<ChevronRight className="disclosure-chevron" />
						</Button>
					</CollapsibleTrigger>
				</div>
			</div>
			<CollapsibleContent lazy><ServiceForm {...form} catalog={catalog} /></CollapsibleContent>
		</article>
	</Collapsible></Reveal>;
}

function ServiceForm({ id, config, apis, disabled, catalog, change }: FormProps & { catalog: ServiceCatalogState }) {
	const compat = serviceCompatSettings(id, config);
	return <div className="service-form">
		{catalog.reloadRequired && <span role="status" className="service-tag">待重载</span>}
		<div className="settings-fields">
			<ServiceText label="服务名称" value={config.name} defaultValue={id} placeholder={id}
				disabled={disabled} change={(value) => change(["name"], value)} />
			<ServiceText label="API 地址" value={config.baseUrl} placeholder="继承 SDK，或填写服务地址"
				disabled={disabled} change={(value) => change(["baseUrl"], value)} />
			<ServiceChoice label="API 协议" value={config.api} options={apis} placeholder="选择 API 协议" required
				disabled={disabled} change={(value) => change(["api"], value)} />
			<ServiceText label="API Key" value={config.apiKey} disabled={disabled} change={(value) => change(["apiKey"], value)} />
			<ServiceThinkingFormat settings={compat} disabled={disabled} change={change} />
		</div>
		<ServiceCompat settings={compat} disabled={disabled} change={change} />
		<Disclosure className="service-disclosure" summary="请求设置" lazy><div className="settings-fields">
			<ServiceBoolean label="强制 Bearer 认证" value={config.authHeader} defaultValue={false}
				disabled={disabled} change={(value) => change(["authHeader"], value)} />
		</div></Disclosure>
		<ServiceModels providerId={id} provider={config} catalog={catalog} disabled={disabled} change={change} />
	</div>;
}
