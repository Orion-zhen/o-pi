import type { GuiModel } from "../../../shared/protocol/state.ts";
import type { ModuleConfigField } from "./module-schema.ts";
import { Switch } from "@/ui/switch.tsx";
import { Input } from "@/ui/input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select.tsx";
import { modelKey } from "@/features/models/model-catalog.ts";
import { ModelSelect } from "@/features/models/model-select.tsx";
import type { ConfigField } from "./module-fields.ts";
import { SettingsListField } from "@/forms/list-field.tsx";
import { SettingsNumber } from "@/forms/number.tsx";

function fieldUnit({ path, unit }: ConfigField) {
	if (path.endsWith("_seconds")) return "秒";
	if (path.endsWith("_tokens")) return "token";
	if (path.endsWith("_usd")) return "$";
	return unit;
}

export function FieldControl({ field, label, schema, value, options, disabled, models, change }: {
	field: ConfigField; label: string; schema: ModuleConfigField; value: unknown; options: ModuleConfigField["choices"];
	disabled: boolean; models: GuiModel[]; change: (value: unknown) => void;
}) {
	if (field.type === "model" && (value === null || typeof value === "string"))
		return <ModelSelect label={label} models={models} disabled={disabled} value={value} change={(model) => change(model && modelKey(model))} />;
	if (options && (typeof value === "string" || value === null && schema.nullable)) {
		const emptyLabel = "使用当前思考等级";
		return <Select value={value ?? "default"} disabled={disabled} onValueChange={next => change(schema.nullable && next === "default" ? null : next)}>
			<SelectTrigger aria-label={label}><SelectValue>{value === null ? emptyLabel : options.find((option) => option.value === value)?.label ?? value}</SelectValue></SelectTrigger><SelectContent>
				{schema.nullable && <SelectItem value="default">{emptyLabel}</SelectItem>}
				{options.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
			</SelectContent>
		</Select>;
	}
	switch (schema.type) {
		case "boolean": if (typeof value === "boolean") return <Switch aria-label={label} checked={value} disabled={disabled} onCheckedChange={change} />; break;
		case "integer": case "number": if (typeof value === "number") return <SettingsNumber label={label} value={value} disabled={disabled}
			unit={fieldUnit(field)} min={schema.minimum} max={schema.maximum} step={schema.type === "integer" ? 1 : "any"} change={change} />; break;
		case "array":
			if (Array.isArray(value) && value.every((item: unknown): item is string => typeof item === "string")) return <SettingsListField label={label} value={value} disabled={disabled} change={change} />;
			break;
		case "string": if (typeof value === "string" || value === null && schema.nullable) return <Input aria-label={label} value={value ?? ""} disabled={disabled}
			minLength={schema.minLength} maxLength={schema.maxLength} onChange={(event) => change(event.target.value || (schema.nullable ? null : ""))} />; break;
	}
	throw new Error(`设置字段缺少有效的展示值: ${field.path}`);
}
