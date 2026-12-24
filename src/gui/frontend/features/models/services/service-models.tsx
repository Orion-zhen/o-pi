import type { ModelType } from "@earendil-works/pi-ai";
import type { ModelServicesDocument } from "../../../../../protocol/config/model-services.ts";
import { modelKey, modelTypes } from "../../../../../harness/models/model.ts";
import { LoaderCircle, RefreshCw } from "lucide";
import { MorphIcon } from "morphicons/react";
import { AnimatePresence } from "motion/react";
import type { ServiceCatalogState } from "./use-service-catalog.ts";
import { modelTypePatch, type DraftDefinition } from "./model-settings.ts";
import type { ConfiguredModel, ServiceView } from "./settings-view.ts";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { Crossfade, InlineFade } from "@/ui/motion/animated.tsx";
import { Hint } from "@/ui/floating/tooltip.tsx";
import type { ChangeConfig } from "./service-draft.ts";
import { useServiceList } from "./add-service-item.tsx";
import { ModelItem } from "./model-item.tsx";

function catalogMessage({ connection }: ServiceCatalogState) {
	switch (connection.status) {
		case "unchecked": return "选择可用会话后获取候选模型";
		case "unsaved": return "可用当前配置获取候选模型，也可手动填写模型 ID";
		case "checking": return "获取候选模型…";
		case "connected": return "";
		case "catalog": return "候选来自 Pi SDK 目录，未验证服务连接";
		case "unsupported": return "不支持当前协议的远端模型查询，可手动填写模型 ID";
		case "unavailable": return "未找到服务配置";
		case "unconfigured": return "请先配置认证，也可直接手动填写模型 ID";
		default: return "获取候选模型失败，可重试或手动填写模型 ID";
	}
}

export function ServiceModels({ service, apis, catalog, disabled, change }: {
	service: ServiceView;
	apis: ModelServicesDocument["apis"];
	catalog: ServiceCatalogState;
	disabled: boolean;
	change: ChangeConfig;
}) {
	const { config: provider, view: { models } } = service;
	const defined = new Set(models.map(modelKey));
	const candidates = new Map(catalog.candidates.map(candidate => [modelKey(candidate), candidate]));
	const available = [...new Set(catalog.candidates.filter(model => !defined.has(modelKey(model))).map(model => model.id))];
	const unused = (id: string, type: ModelType) => !defined.has(modelKey({ id, type }));
	const { connection, canRetry, retry } = catalog;
	const loading = connection.status === "checking";
	const firstCheck = connection.status === "unchecked" || connection.status === "unsaved";
	const status = catalogMessage(catalog);
	const availableLabel = `${available.length} 个可添加的模型`;

	function newDefinition(id: string, type: ModelType): DraftDefinition {
		return candidates.get(modelKey({ id, type })) ?? (type === "chat" ? { id } : { id, type });
	}

	const list = useServiceList("模型", {
		disabled, suggestions: available,
		prepare: id => {
			const choices = modelTypes.filter(type => unused(id, type));
			const type = choices.find(type => candidates.has(modelKey({ id, type }))) ?? choices[0];
			return type && (() => {
				change(["models", models.length], newDefinition(id, type));
				return modelKey({ type, id });
			});
		},
	});

	function changeType(model: ConfiguredModel, type: ModelType) {
		const { id, index, configured } = model;
		for (const [field, value] of modelTypePatch(configured, newDefinition(id, type))) {
			change(["models", index, field], value);
		}
		list.expand(modelKey({ id, type }));
	}

	return <section className="service-models" aria-label="服务模型">
		<header className="service-section-heading">
			<div className="service-section-title">
				<h4>模型</h4>
				<span className="flex items-center gap-1">
					<span className="service-model-count" role="status"><Crossfade value={`${models.length} 个模型`} /></span>
					<AnimatePresence initial={false}>
						{available.length > 0 && <Hint content={availableLabel}>
							<InlineFade className="service-model-count service-model-available" role="status" aria-label={availableLabel}>
								<Crossfade value={`+${available.length}`} />
							</InlineFade>
						</Hint>}
					</AnimatePresence>
				</span>
			</div>
			<div className="service-section-actions">
				<Button size="sm" variant="outline" disabled={!canRetry} onClick={retry}>
					<MorphIcon icon={loading ? LoaderCircle : RefreshCw} spring="smooth" size="1em" className={loading ? "animate-spin" : undefined} />
					{firstCheck ? "获取模型" : "重新获取"}
				</Button>
				{list.button}
			</div>
		</header>
		{status && <p className="service-tag" role="status">{status}</p>}
		{list.form}
		<div className="service-model-list"><AnimatePresence initial={false}>
			{models.map((model) => {
				const key = modelKey(model);
				return <ModelItem key={key} model={model} provider={provider} apis={apis[model.type]}
					types={modelTypes.filter(type => type === model.type || unused(model.id, type))} changeType={type => changeType(model, type)}
					{...list.entry(key)} disabled={disabled} change={change} />;
			})}
		</AnimatePresence></div>
		<Feedback message={models.length === 0 && !list.adding ? "暂无模型" : ""} />
	</section>;
}
