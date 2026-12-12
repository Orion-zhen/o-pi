import { useContext } from "react";
import { editJsonc } from "@/forms/config-text.ts";
import { LoaderCircle, RefreshCw } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { ChangeConfig, ChangeDraft } from "./service-draft.ts";
import { serviceCompatSettings } from "./compat-settings.ts";
import type { DraftProvider } from "./model-settings.ts";
import { Button } from "@/ui/button.tsx";
import { Disclosure } from "@/ui/disclosure.tsx";
import { ModelApiChoicesContext, ServiceBoolean, ServiceChoice, ServiceText } from "./service-fields.tsx";
import { ServiceCompat } from "./service-compat.tsx";
import { ServiceThinkingFormat } from "./service-thinking-format.tsx";
import { ServiceModels } from "./service-models.tsx";
import type { ServiceCatalogState } from "./use-service-catalog.ts";

interface ServiceFormProps {
	id: string;
	config: DraftProvider;
	disabled: boolean;
	catalog: ServiceCatalogState;
	changeDraft: ChangeDraft;
}

export function ServiceForm({ id, config, disabled, catalog, changeDraft }: ServiceFormProps) {
	const apis = useContext(ModelApiChoicesContext);
	const { connection, canRetry, retry } = catalog;
	const loading = connection.status === "checking";
	const firstCheck = connection.status === "unchecked" || connection.status === "unsaved";
	const compat = serviceCompatSettings(id, config);
	const change: ChangeConfig = (path, value) => {
		changeDraft((current) => editJsonc(current, ["providers", id, ...path], value));
	};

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
		<ServiceModels providerId={id} provider={config} catalog={catalog} disabled={disabled} change={change}
			actions={<Button size="sm" variant="outline" disabled={!canRetry} onClick={retry}>
				<MorphIcon icon={loading ? LoaderCircle : RefreshCw} spring="smooth" size="1em" className={loading ? "animate-spin" : undefined} />{firstCheck ? "获取模型" : "重新获取"}
			</Button>} />
	</div>;
}
