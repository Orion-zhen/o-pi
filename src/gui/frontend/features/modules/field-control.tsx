import type { GuiModel } from "../../../shared/protocol/state.ts";
import type { ModuleConfigField } from "./module-schema.ts";
import { Switch } from "@/ui/switch.tsx";
import { Input } from "@/ui/input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select.tsx";
import { RadioGroup, RadioGroupItem } from "@/ui/radio-group.tsx";
import { Label } from "@/ui/label.tsx";
import { ModelSelect } from "@/features/models/model-select.tsx";
import type { ConfigField } from "./module-fields.ts";
import { SettingsListField } from "@/forms/list-field.tsx";
import { SettingsNumber } from "@/forms/number.tsx";

export function FieldControl({ field, label, schema, value, options, disabled, models, change }: {
	field: ConfigField; label: string; schema: ModuleConfigField; value: unknown; options: readonly string[] | undefined;
	disabled: boolean; models: GuiModel[]; change: (value: unknown) => void;
}) {
	if (field.type === "model" && (value === null || typeof value === "string"))
		return <ModelSelect label={label} models={models} disabled={disabled} value={value} change={change} />;
	if (field.type === "radio" && options && typeof value === "string")
		return <RadioGroup className="settings-radio-group" orientation="horizontal" aria-label={label} value={value} disabled={disabled} onValueChange={change}>
			{options.map((option) => <Label key={option} className="settings-radio-option"><RadioGroupItem value={option} />{field.optionLabels?.[option] ?? option}</Label>)}
		</RadioGroup>;
	if (options && (typeof value === "string" || value === null && schema.nullable)) {
		const emptyLabel = "使用当前思考等级";
		return <Select value={value ?? "default"} disabled={disabled} onValueChange={next => change(schema.nullable && next === "default" ? null : next)}>
			<SelectTrigger aria-label={label}><SelectValue>{value ?? emptyLabel}</SelectValue></SelectTrigger><SelectContent>
				{schema.nullable && <SelectItem value="default">{emptyLabel}</SelectItem>}
				{options.map(option => <SelectItem key={option} value={option}>{option}</SelectItem>)}
			</SelectContent>
		</Select>;
	}
	if (field.type === "millisecondsAsSeconds" && typeof value === "number") return <SettingsNumber label={label} value={value / 1000} disabled={disabled}
		unit="秒" min={schema.minimum === undefined ? undefined : schema.minimum / 1000} max={schema.maximum === undefined ? undefined : schema.maximum / 1000}
		step={0.001} change={(seconds) => change(Math.round(seconds * 1000))} />;
	switch (schema.type) {
		case "boolean": if (typeof value === "boolean") return <Switch aria-label={label} checked={value} disabled={disabled} onCheckedChange={change} />; break;
		case "integer": case "number": if (typeof value === "number") return <SettingsNumber label={label} value={value} disabled={disabled}
			unit={field.path.endsWith("_seconds") ? "秒" : undefined} min={schema.minimum} max={schema.maximum} step={schema.type === "integer" ? 1 : "any"} change={change} />; break;
		case "array":
			if (Array.isArray(value) && value.every((item: unknown): item is string => typeof item === "string")) return <SettingsListField label={label} value={value} disabled={disabled} change={change} />;
			break;
		case "string": if (typeof value === "string" || value === null && schema.nullable) return <Input aria-label={label} value={value ?? ""} disabled={disabled}
			minLength={schema.minLength} maxLength={schema.maxLength} onChange={(event) => change(event.target.value || (schema.nullable ? null : ""))} />; break;
	}
	throw new Error(`设置字段缺少有效的展示值: ${field.path}`);
}
