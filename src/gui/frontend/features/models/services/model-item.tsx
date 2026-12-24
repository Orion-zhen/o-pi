import { useContext } from "react";
import { Image, MessageSquare, Shapes } from "lucide-react";
import type { ModelType } from "@earendil-works/pi-ai";
import { overrideKeys } from "../../../../../harness/models/model.ts";
import { SettingsChoice, SettingsRow } from "@/forms/settings-controls.tsx";
import { ReorderButtons } from "@/forms/reorder-buttons.tsx";
import { ConfirmAction } from "@/ui/feedback/confirm-action.tsx";
import { Disclosure } from "@/ui/layout/disclosure.tsx";
import { Hint } from "@/ui/floating/tooltip.tsx";
import { modelLabels, type DraftProvider } from "./model-settings.ts";
import type { ConfiguredModel } from "./settings-view.ts";
import type { ChangeConfig } from "./service-draft.ts";
import { serviceFields, ServiceBoolean, ServiceChoice, ServiceInput, ServiceNumber, ServiceOutput, ServiceText } from "./service-fields.tsx";
import { ClassifierCompat, ServiceCompat, ServiceThinkingFormat } from "./service-compat.tsx";
import { ServiceEntry, type EntryState } from "./service-entry.tsx";
import { CostResetContext, ServiceCost } from "./service-cost.tsx";
import { ServiceThinking } from "./service-thinking.tsx";

const modelIcons = { chat: MessageSquare, image: Image, classifier: Shapes };

export function ModelItem({ model, provider, apis, types, changeType, open, setOpen, disabled, change }: EntryState & {
	model: ConfiguredModel;
	types: ModelType[];
	changeType: (type: ModelType) => void;
	provider: DraftProvider;
	apis: string[];
	disabled: boolean;
	change: ChangeConfig;
}) {
	const resetKey = useContext(CostResetContext);
	const { id, type, index, defaults, configured: fields, errors } = model;
	const label = type === "chat" ? id : `${modelLabels[type]} ${id}`;
	const name = fields.name || id;
	const TypeIcon = modelIcons[type];
	const edit: ChangeConfig = (path, value) => change(["models", index, ...path], value);
	const field = serviceFields(fields, defaults, disabled, edit);
	const overrideKey = overrideKeys[type];
	const override = provider[overrideKey]?.[id];
	const protocol = <ServiceChoice label="模型 API 协议" value={fields.api} defaultValue={undefined} options={apis} disabled={disabled}
		required={!model.inheritLabel} placeholder="请选择" error={open ? errors.api : undefined}
		{...(model.inheritLabel && { unsetLabel: model.inheritLabel })}
		change={value => edit(["api"], value)} />;

	return <ServiceEntry kind="模型" id={label} open={open} setOpen={setOpen} collapsedError={model.error}
		summary={<>
			<Hint content={`${modelLabels[type]}模型`}><TypeIcon className="service-model-type" size="1em" /></Hint>
			<strong className="service-model-name">{name}{name !== id && <span>{id}</span>}</strong>
		</>}
		actions={<>
			<ReorderButtons label={label} index={index} items={provider.models ?? []} disabled={disabled}
				change={(next) => change(["models"], next)} />
			<ConfirmAction label={`删除模型 ${label}`} disabled={disabled} confirm={() => edit([], undefined)} />
		</>}>
		<div className="service-model-form">
			{override && Object.keys(override).length > 0 && <p className="service-tag">运行时优先使用 {overrideKey} 中的同名覆盖项。请在 models.json 中修改覆盖项。</p>}
			<ServiceText label="模型名称" {...field("name")} placeholder={defaults.name} />
			<SettingsRow label="模型类型" layout="choice">
				<SettingsChoice label="模型类型" value={type} disabled={disabled} change={changeType}
					options={types.map(value => ({ value, label: modelLabels[value] }))} />
			</SettingsRow>
			{type !== "chat" && protocol}
			{type !== "image" && <ServiceNumber label="上下文 Token" required={type === "classifier"}
				{...serviceFields(fields, defaults, disabled, edit)("contextWindow")} error={open ? errors.contextWindow : undefined} placeholder={type === "classifier" ? undefined : String(defaults.contextWindow)} />}
			<ServiceInput label="输入类型" {...field("input")} />
			{type === "image" && <ServiceOutput {...serviceFields(fields, defaults, disabled, edit)("output")} />}
			{type === "classifier" && model.systemOne && <ClassifierCompat own={fields.compat} defaults={defaults.compat} disabled={disabled} change={edit} />}
			{type === "chat" && <ChatSettings model={model} disabled={disabled} edit={edit} />}
			<ServiceCompat disabled={disabled} change={edit}
				{...(type === "chat" && { settings: model.compat, reasoning: model.thinking.reasoning, invalid: !!errors.api })}>
				{type === "chat" && protocol}
				<ServiceText label="模型 API 地址" value={fields.baseUrl} defaultValue={undefined} disabled={disabled}
					change={value => edit(["baseUrl"], value)} placeholder={provider.baseUrl ?? "继承 SDK"} />
			</ServiceCompat>
			{type === "chat" && <ServiceThinking mapping={model.thinking} disabled={disabled} change={edit} />}
			<Disclosure className="service-disclosure" summary="计费" lazy>
				<ServiceCost key={resetKey} cost={fields.cost} disabled={disabled} change={edit} />
			</Disclosure>
		</div>
	</ServiceEntry>;
}

function ChatSettings({ model, disabled, edit }: {
	model: Extract<ConfiguredModel, { type: "chat" }>; disabled: boolean; edit: ChangeConfig;
}) {
	const { defaults, compat, thinking, configured: fields } = model;
	const field = serviceFields(fields, defaults, disabled, edit);
	const sampling = serviceFields(fields.samplingParams ?? {}, {}, disabled, edit, "samplingParams");
	const outputHint = compat.api === "openai-completions" || compat.api === "openai-responses" ? "不限制（由服务端决定）" : "继承 SDK 输出预算";
	const defaultLevel = fields.defaultThinkingLevel;
	const levelAvailable = (level: string) => thinking.rows.some((row) => row.level === level && row.available);
	const defaultUnavailable = defaultLevel !== undefined && !levelAvailable(defaultLevel);
	return <>
		<ServiceNumber label="最大输出 Token" {...field("maxTokens")} placeholder={outputHint} />
		<ServiceBoolean label="思考能力" {...field("reasoning")} />
		<ServiceThinkingFormat settings={compat} disabled={disabled} change={edit} />
		<ServiceChoice label="默认思考等级" {...field("defaultThinkingLevel")}
			options={thinking.rows.map((row) => row.level)} optionAvailable={levelAvailable} unsetLabel="不指定"
			unavailable={!thinking.reasoning ? "开启思考能力后可设置默认等级。" : undefined}
			hint={defaultUnavailable ? "已配置的等级当前不可选，运行时会自动调整。请改选或重置。" : undefined} />
		<Disclosure className="service-disclosure" summary="采样参数" lazy><div className="settings-fields">
			{([["temperature", "温度"], ["top_p", "Top P"], ["top_k", "Top K"]] as const).map(([key, label]) =>
				<ServiceNumber key={key} label={label} {...sampling(key)} />)}
		</div></Disclosure>
	</>;
}
