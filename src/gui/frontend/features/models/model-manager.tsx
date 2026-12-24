import { ReorderButtons } from "@/forms/reorder-buttons.tsx";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { NotificationErrorContext } from "@/ui/feedback/notifications.tsx";
import { AnimatePresence } from "motion/react";
import { ListItem } from "@/ui/motion/animated.tsx";
import { Cpu, ListX, LoaderCircle, Search } from "lucide-react";
import { Check, LoaderCircle as LoaderCircleData, Play, Save } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { SessionFrame } from "@/features/sessions/session-state.ts";
import type { Send } from "@/connection/connection.ts";
import { useOperation } from "@/connection/use-operation.ts";
import { modelScope, modelSearch, sameModel, type ScopeRow } from "../../../../client/model-catalog.ts";
import { ModelTitle } from "./model-title.tsx";
import { ThinkingControl } from "./model-controls.tsx";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { Checkbox } from "@/ui/controls/checkbox.tsx";
import { SearchInput } from "@/ui/controls/search-input.tsx";
import "./models.css";

export function ModelManager({ snapshot, send, disabled: blocked }: {
	snapshot: SessionFrame; send: Send; disabled: boolean;
}) {
	const notifyError = useContext(NotificationErrorContext);
	useEffect(() => { void send({ action: "refreshModelCatalog" }).catch(notifyError); }, [send, notifyError]);
	const [query, setQuery] = useState("");
	const [saved, setSaved] = useState<string | null>(null);
	const defaults = snapshot.defaultModel;
	const { ids: scope, selected, others, change } = modelScope(snapshot, modelSearch(query));
	const signature = JSON.stringify(scope);
	const { state, run, error } = useOperation((action: Parameters<Send>[0]) => send(action).then(() => signature), (saved, action) => {
		if (action.action === "persistModels") setSaved(saved);
	});
	const pending = state.state === "pending" ? state.args[0].action : null;
	const defaultSaved = state.state === "succeeded" && state.args[0].action === "persistDefaultModel";
	const status = defaultSaved ? "已保存默认模型和思考等级"
		: saved === signature && !snapshot.modelScopeChanged ? "已保存常用模型" : "切换仅影响当前会话";
	const disabled = blocked || pending !== null;
	const update = (models: string[]) => run({ action: "scopeModels", models });
	const row = ({ id, model, index }: ScopeRow) => {
		const active = model && sameModel(snapshot.model, model);
		const action = active ? "当前模型" : "使用模型";
		const choose = model && (() => run({ action: "model", provider: model.provider, id: model.id }));
		return <ListItem className={`model-row${model ? "" : " model-row-unavailable"}`} key={id}>
			<Checkbox aria-label={`已选模型 ${id}`} checked={index !== undefined} disabled={disabled}
				onCheckedChange={(checked) => update(change([id], checked === true))} />
			<div className="model-name">
				<strong>{model ? <ModelTitle model={model} /> : id}</strong>
				<small>{model ? id : "不可用"}</small>
			</div>
			<div className="model-row-actions">
				{index !== undefined && <ReorderButtons label={id} items={scope} index={index} disabled={disabled} change={update} />}
				<IconButton label={`${action} ${id}`} tooltip={action} size="icon-sm" variant={active ? "secondary" : "ghost"}
					disabled={disabled || !model || active} onClick={choose}>
					<MorphIcon icon={active ? Check : Play} spring="smooth" size="1em" />
				</IconButton>
			</div>
		</ListItem>;
	};
	const group = (title: string, rows: ReactNode[], empty: string) => <section aria-label={title}>
		<h3>{title}</h3>
		<ul><AnimatePresence initial={false}>{rows}</AnimatePresence></ul>
		{rows.length === 0 && <p className="model-empty">{empty}</p>}
	</section>;
	return (
		<section className="model-manager" aria-label="模型管理">
			<div className="model-manager-content">
				<div className="current-model">
					<Cpu aria-hidden="true" />
					<div>
						<small>当前模型</small>
						<strong>{snapshot.model ? <ModelTitle model={snapshot.model} /> : "尚未选择"}</strong>
					</div>
					<ThinkingControl snapshot={snapshot} change={(level) => run({ action: "thinking", level })} disabled={disabled} />
					<Button variant="outline" disabled={disabled || !snapshot.model}
						onClick={() => run({ action: "persistDefaultModel" })}>
						{pending === "persistDefaultModel" && <LoaderCircle className="animate-spin" />}
						设为默认
					</Button>
				</div>
				<p className="model-default-summary">
					全局默认：{defaults.provider ?? "未设置提供方"} / {defaults.id ?? "未设置模型"} · {defaults.thinking}
				</p>
				<SearchInput icon={Search} aria-label="搜索模型" placeholder="搜索名称、提供方、模型 ID 或标签"
					value={query} onValueChange={setQuery} />
				<div className="model-manager-toolbar">
					<p>已选 {scope.length} 个模型</p>
					<IconButton label="清空已选模型" disabled={disabled || !scope.length} onClick={() => update([])}>
						<ListX />
					</IconButton>
				</div>
				<div className="model-catalog">
					{group("已选模型", selected.map(row),
						scope.length ? "没有匹配的已选模型。" : "添加常用模型后，可在输入框中快速切换。")}
					{group("可用模型", others.map(row),
						snapshot.models.length ? "没有其他匹配的模型。" : "暂无可用模型，请先配置认证。")}
				</div>
			</div>
			<footer className="model-manager-footer">
				<div className="model-manager-status">
					<Feedback compact message={error || status} tone={error ? "error" : "info"} />
				</div>
				<Button disabled={disabled || !snapshot.modelScopeChanged} aria-busy={pending === "persistModels"} onClick={() => run({ action: "persistModels" })}>
					<MorphIcon icon={pending === "persistModels" ? LoaderCircleData : Save} spring="smooth" size="1em"
						className={pending === "persistModels" ? "animate-spin" : undefined} />
					保存常用模型
				</Button>
			</footer>
		</section>
	);
}
