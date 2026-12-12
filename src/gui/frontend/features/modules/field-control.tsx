import { useId, type ReactNode } from "react";
import type { ModelInfo } from "../../../../harness/runtime/presentation/protocol/state.ts";
import type { ModuleConfigChoice, ModuleConfigField } from "./module-schema.ts";
import { Switch } from "@/ui/switch.tsx";
import { Input } from "@/ui/input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select.tsx";
import { modelKey } from "../../../../harness/runtime/presentation/model-catalog.ts";
import { ModelSelect } from "@/features/models/model-select.tsx";
import type { ConfigField } from "./module-fields.ts";
import { SettingsChoice, SettingsRow } from "@/forms/settings-controls.tsx";
import { SettingsListField } from "@/forms/list-field.tsx";
import { SettingsNumber } from "@/forms/number.tsx";
import { isRecord } from "../../../../harness/platform/record.ts";

function fieldUnit({ path, unit }: ConfigField) {
	if (path.endsWith("_seconds")) return "秒";
	if (path.endsWith("_tokens")) return "token";
	if (path.endsWith("_usd")) return "$";
	return unit;
}

type ChoiceProps = {
	label: string; value: string | null; options: ModuleConfigChoice[]; disabled: boolean;
	emptyLabel?: string | undefined; change: (value: string | null) => void;
};

function SelectField({ label, value, options, emptyLabel, disabled, change, display }: ChoiceProps & { display?: string | undefined }) {
	return <Select value={value ?? "default"} disabled={disabled} onValueChange={next => change(emptyLabel && next === "default" ? null : next)}>
		<SelectTrigger aria-label={label}><SelectValue>{display ?? value ?? emptyLabel}</SelectValue></SelectTrigger>
		<SelectContent>
			{emptyLabel && <SelectItem value="default">{emptyLabel}</SelectItem>}
			{options.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
		</SelectContent>
	</Select>;
}

function ThinkingSelect({ model, ...props }: ChoiceProps & { model: ModelInfo | null | undefined }) {
	if (!model) return <SelectField {...props} options={[]} disabled />;
	const { value } = props;
	const options = props.options.filter(option => model.thinking.levels.some(level => level === option.value));
	const effective = value && model.thinking.resolved[value];
	const display = effective && effective !== value ? `${value}（当前按 ${effective} 执行）` : undefined;
	return <SelectField {...props} options={options} disabled={props.disabled || !options.length} display={display} />;
}

export function ConfigRow({ field, schema, valueAt, models, currentModel, disabled, reset, change }: {
	field: ConfigField; schema: ModuleConfigField & { title: string }; valueAt: (path: string) => unknown;
	models: ModelInfo[]; currentModel: ModelInfo | null; disabled: boolean;
	reset?: { defaultValue: unknown; apply: () => void } | undefined; change: (value: unknown) => void;
}) {
	const id = useId();
	const label = schema.title;
	const value = valueAt(field.path);
	const props = { label, disabled, change };
	const row = (control: ReactNode, layout: "choice" | "inline" | "wide" | "fluid" = "inline") =>
		<SettingsRow label={label} layout={layout} disabled={disabled} {...(reset && { reset: { value, ...reset } })}
			{...(schema.type === "boolean" && { htmlFor: id })}>{control}</SettingsRow>;

	if (schema.type === "boolean" && typeof value === "boolean")
		return row(<Switch id={id} aria-label={label} checked={value} disabled={disabled} onCheckedChange={change} />);
	if ((schema.type === "integer" || schema.type === "number") && typeof value === "number")
		return row(<SettingsNumber {...props} value={value} unit={fieldUnit(field)} min={schema.minimum} max={schema.maximum} step={schema.type === "integer" ? 1 : "any"} />);
	if (schema.type === "array" && Array.isArray(value) && value.every((item: unknown) => typeof item === "string"))
		return row(<SettingsListField {...props} value={value} />, "wide");
	const validString = typeof value === "string" || value === null && schema.nullable;
	if (schema.type !== "string" || !validString)
		throw new Error(`设置字段缺少有效的展示值: ${field.path}`);

	if (field.type === "model") return row(<ModelSelect label={label} disabled={disabled} models={models} value={value} change={model => change(model && modelKey(model))} />, "fluid");
	if (field.type === "profile") {
		const profiles = valueAt("profiles");
		if (!isRecord(profiles)) throw new Error("Discord 配置缺少 profiles");
		const options = Object.keys(profiles).map(value => ({ value, label: value }));
		return row(<SelectField {...props} options={options} value={value} />);
	}
	const options = schema.choices;
	if (!options) return row(<Input aria-label={label} value={value ?? ""} disabled={disabled}
		onChange={event => change(event.target.value || (schema.nullable ? null : ""))} />, "fluid");
	if (field.type !== "thinking" && !schema.nullable && value !== null)
		return row(<SettingsChoice {...props} value={value} options={options} />, "choice");
	const select = { ...props, options, value, emptyLabel: schema.nullable ? "使用当前思考等级" : undefined };
	if (field.type !== "thinking") return row(<SelectField {...select} />);
	const key = valueAt(field.path.replace(/[^.]+$/, "model"));
	const model = key === null ? currentModel : models.find(model => modelKey(model) === key);
	return row(<ThinkingSelect {...select} model={model} />);
}
