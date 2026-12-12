import { useRef, useState } from "react";
import { LoaderCircle, RefreshCw } from "lucide";
import { MorphIcon } from "morphicons/react";
import { AnimatePresence } from "motion/react";
import { Plus } from "lucide-react";
import type { ServiceCatalogState } from "./use-service-catalog.ts";
import { configuredModels, type DraftProvider } from "./model-settings.ts";
import { modelSettingsView } from "./settings-view.ts";
import { Feedback } from "@/ui/feedback.tsx";
import { Button } from "@/ui/button.tsx";
import { Reveal } from "@/ui/motion/animated.tsx";
import type { ChangeConfig } from "./service-draft.ts";
import { AddServiceItem } from "./add-service-item.tsx";
import { ModelItem } from "./model-item.tsx";

function catalogMessage({ connection, candidates, draft, reloadRequired }: ServiceCatalogState, available: number) {
	switch (connection.status) {
		case "unchecked": return "选择可用会话后获取候选模型";
		case "unsaved": return "可用当前配置获取候选模型，也可手动填写模型 ID";
		case "checking": return "获取候选模型…";
		case "connected":
			if (!draft && !reloadRequired) return "";
			if (!candidates.length) return "服务未返回模型，可手动填写模型 ID";
			return available ? `有 ${available} 个可添加的候选模型，点击“添加模型”选择` : "候选模型已全部添加";
		case "catalog": return "候选来自 Pi SDK 目录，未验证服务连接";
		case "unsupported": return "不支持当前协议的远端模型查询，可手动填写模型 ID";
		case "unavailable": return "未找到服务配置";
		case "unconfigured": return "请先配置认证，也可直接手动填写模型 ID";
		default: return "获取候选模型失败，可重试或手动填写模型 ID";
	}
}

export function ServiceModels({ providerId, provider, catalog, disabled, change }: {
	providerId: string;
	provider: DraftProvider;
	catalog: ServiceCatalogState;
	disabled: boolean;
	change: ChangeConfig;
}) {
	const [adding, setAdding] = useState(false);
	const addButton = useRef<HTMLButtonElement>(null);
	const cancel = () => { setAdding(false); addButton.current?.focus(); };
	const [expanded, setExpanded] = useState<string>();
	const models = configuredModels(provider);
	const definitions = provider.models ?? [];
	const ids = definitions.map(({ id }) => id);
	const defined = new Set(ids);
	const available = catalog.candidates.filter(({ id }) => !defined.has(id));
	const { connection, canRetry, retry } = catalog;
	const loading = connection.status === "checking";
	const firstCheck = connection.status === "unchecked" || connection.status === "unsaved";
	const status = catalogMessage(catalog, available.length);
	const add = (id: string) => {
		const model = available.find((model) => model.id === id) ?? { id };
		change(["models", definitions.length], model);
		setAdding(false);
		setExpanded(id);
	};

	return <section className="service-models" aria-label="服务模型">
		<header className="service-section-heading">
			<div className="service-section-title">
				<h4>模型</h4><span className="service-model-count" role="status">{models.length} 个模型</span>
			</div>
			<div className="service-section-actions">
				<Button size="sm" variant="outline" disabled={!canRetry} onClick={retry}>
					<MorphIcon icon={loading ? LoaderCircle : RefreshCw} spring="smooth" size="1em" className={loading ? "animate-spin" : undefined} />
					{firstCheck ? "获取模型" : "重新获取"}
				</Button>
				<Button ref={addButton} variant="ghost" size="sm" disabled={disabled} aria-expanded={adding} onClick={() => setAdding(!adding)}><Plus />添加模型</Button>
			</div>
		</header>
		{status && <p className="service-tag" role="status">{status}</p>}
		<AnimatePresence initial={false}>{adding && <Reveal key="add">
			<AddServiceItem label="模型 ID" disabled={disabled} existing={ids}
				suggestions={available.map(({ id }) => id)} cancel={cancel} add={add} />
		</Reveal>}</AnimatePresence>
		<div className="service-model-list"><AnimatePresence initial={false}>
			{models.map((model) => <ModelItem key={model.id} model={model} settings={modelSettingsView(providerId, provider, model)}
				open={expanded === model.id} setOpen={(open) => setExpanded(open ? model.id : undefined)}
				disabled={disabled} change={change} definitions={definitions} />)}
		</AnimatePresence></div>
		<Feedback message={models.length === 0 && !adding ? "暂无模型" : ""} />
	</section>;
}
