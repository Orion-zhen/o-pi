import { ReorderButtons } from "@/forms/reorder-buttons.tsx";
import { useContext } from "react";
import { RotateCcw } from "lucide-react";
import type { DraftProvider, ModelSettings } from "./model-settings.ts";
import type { ModelSettingsView } from "./settings-view.ts";
import { IconButton } from "@/ui/icon-button.tsx";
import { ConfirmAction } from "@/ui/confirm-action.tsx";
import { Disclosure } from "@/ui/disclosure.tsx";
import type { ChangeConfig } from "./service-draft.ts";
import { serviceFields, ServiceBoolean, ServiceChoice, ServiceInput, ServiceNumber, ServiceText, textValue } from "./service-fields.tsx";
import { ServiceCompat, ServiceThinkingFormat } from "./service-compat.tsx";
import { ServiceEntry, type EntryState } from "./service-entry.tsx";
import { CostResetContext, ServiceCost } from "./service-cost.tsx";
import { ServiceThinking } from "./service-thinking.tsx";

export function ModelItem({ model, settings, open, setOpen, disabled, change, definitions }: EntryState & {
	model: ModelSettings;
	settings: ModelSettingsView;
	disabled: boolean;
	change: ChangeConfig;
	definitions: NonNullable<DraftProvider["models"]>;
}) {
	const resetKey = useContext(CostResetContext);
	const { defaults, compat, thinking, overrides } = settings;
	const { id, configured: fields } = model;
	const manualIndex = model.kind === "definition" ? model.index : model.definition?.index;
	const fieldPath = model.kind === "definition" ? ["models", model.index] : ["modelOverrides", id];
	const name = fields.name || defaults.name || id;
	const edit: ChangeConfig = (path, value) => change([...fieldPath, ...path], value);
	const field = serviceFields(fields, defaults, disabled, edit);
	const sampling = serviceFields(fields.samplingParams ?? {}, defaults.samplingParams ?? {}, disabled, edit, "samplingParams");
	const outputHint = defaults.maxTokens !== undefined ? `继承：${defaults.maxTokens}`
		: compat.api === "openai-completions" || compat.api === "openai-responses" ? "不限制（由服务端决定）" : "继承 SDK 输出预算";
	const defaultLevel = fields.defaultThinkingLevel ?? defaults.defaultThinkingLevel;
	const levelAvailable = (level: string) => thinking.rows.some((row) => row.level === level && row.available);
	const defaultUnavailable = defaultLevel !== undefined && !levelAvailable(defaultLevel);

	return <ServiceEntry kind="模型" id={id} open={open} setOpen={setOpen}
		summary={<><strong>{name}</strong>{name !== id && <span>{id}</span>}</>}
		actions={<>
			{manualIndex !== undefined && <ReorderButtons label={id} index={manualIndex} items={definitions} disabled={disabled}
				change={(next) => change(["models"], next)} />}
			{model.kind === "override" && Object.keys(overrides).length > 0 && <IconButton size="icon-sm"
				label={`还原模型设置 ${id}`} tooltip="还原模型设置" disabled={disabled} onClick={() => edit([], undefined)}><RotateCcw /></IconButton>}
			{manualIndex !== undefined && <ConfirmAction label={`删除模型 ${id}`} disabled={disabled}
				confirm={() => change(["models", manualIndex], undefined)} />}
		</>}>
		<div className="service-model-form">
			<ServiceText label="模型名称" {...field("name")} placeholder={defaults.name ?? ""} />
			<ServiceNumber label="上下文 Token" {...field("contextWindow")} placeholder={textValue(defaults.contextWindow) || "继承 SDK"} />
			<ServiceNumber label="最大输出 Token" {...field("maxTokens")} placeholder={outputHint} />
			<ServiceInput label="输入类型" {...field("input")} />
			<ServiceBoolean label="思考能力" {...field("reasoning")} placeholder="继承 SDK" />
			<ServiceThinkingFormat settings={compat} disabled={disabled} change={edit} />
			<ServiceChoice label="默认思考等级" {...field("defaultThinkingLevel")}
				options={thinking.rows.map((row) => row.level)} optionAvailable={levelAvailable} unsetLabel="不指定"
				unavailable={!thinking.reasoning ? "开启思考能力后可设置默认等级。" : undefined}
				hint={defaultUnavailable ? "已配置的等级当前不可选，运行时会自动调整。请改选或重置。" : undefined} />
			<Disclosure className="service-disclosure" summary="计费" lazy>
				<ServiceCost key={`${model.kind}:${resetKey}`} model={model} disabled={disabled} change={edit} />
			</Disclosure>
			<Disclosure className="service-disclosure" summary="采样参数" lazy><div className="settings-fields">
				{([["temperature", "温度"], ["top_p", "Top P"], ["top_k", "Top K"]] as const).map(([key, label]) =>
					<ServiceNumber key={key} label={label} {...sampling(key)} placeholder={textValue(defaults.samplingParams?.[key])} />)}
			</div></Disclosure>
			<ServiceCompat settings={compat} reasoning={thinking.reasoning} disabled={disabled} change={edit} />
			<ServiceThinking mapping={thinking} disabled={disabled} change={edit} />
		</div>
	</ServiceEntry>;
}
