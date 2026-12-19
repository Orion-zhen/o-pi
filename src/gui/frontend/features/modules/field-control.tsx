import { useId, type ReactNode } from "react";
import type { ModelInfo, SessionSnapshot } from "../../../../protocol/session-snapshot.ts";
import type { ModuleConfigField } from "./module-schema.ts";
import { manualToolNames, toolEntries } from "../../../../harness/tools/defaults/entries.ts";
import { isEditableTool } from "../../../../harness/tools/defaults/types.ts";
import { Switch } from "@/ui/switch.tsx";
import { Input } from "@/ui/input.tsx";
import { SettingsToolField } from "@/forms/tool-field.tsx";
import { modelKey } from "../../../../client/model-catalog.ts";
import { ModelSelect } from "@/features/models/model-select.tsx";
import type { ConfigField } from "./module-fields.ts";
import { SettingsChoice, SettingsRow, SettingsSelect } from "@/forms/settings-controls.tsx";
import { SettingsListField } from "@/forms/list-field.tsx";
import { SettingsNumber } from "@/forms/number.tsx";
import { isRecord } from "../../../../harness/platform/record.ts";

function fieldUnit({ path, unit }: ConfigField) {
	if (path.endsWith("_seconds")) return "秒";
	if (path.endsWith("_tokens")) return "token";
	if (path.endsWith("_usd")) return "$";
	return unit;
}

export function ConfigRow({ field, schema, valueAt, models, currentModel, tools = [], disabled, reset, change }: {
	field: ConfigField; schema: ModuleConfigField & { title: string }; valueAt: (path: string) => unknown;
	models: ModelInfo[]; currentModel: ModelInfo | null; tools?: SessionSnapshot["tools"]; disabled: boolean;
	reset?: { defaultValue: unknown; apply: () => void } | undefined; change: (value: unknown) => void;
}) {
	const id = useId();
	const label = schema.title;
	const value = valueAt(field.path);
	const props = { label, disabled, change };
	const row = (control: ReactNode, layout: "choice" | "inline" | "wide" | "fluid" = "inline") =>
		<SettingsRow label={label} layout={layout} disabled={disabled} {...(reset && { reset: { value, ...reset } })}
			{...(schema.type === "boolean" && { htmlFor: id })}>{control}</SettingsRow>;

	if (field.type === "defaultTools") {
		const entries = toolEntries(value);
		if (!entries) throw new Error("缺少默认工具列表");
		const available = tools.filter(tool => !tool.mcp && isEditableTool(tool));
		return row(<SettingsToolField {...props} tools={available} value={manualToolNames(entries)} />, "wide");
	}
	if (schema.type === "boolean" && typeof value === "boolean")
		return row(<Switch id={id} aria-label={label} checked={value} disabled={disabled} onCheckedChange={change} />);
	if ((schema.type === "integer" || schema.type === "number") && typeof value === "number")
		return row(<SettingsNumber {...props} value={value} unit={fieldUnit(field)} limits={schema} step={schema.type === "integer" ? 1 : "any"} />);
	if (schema.type === "array" && Array.isArray(value) && value.every((item: unknown) => typeof item === "string"))
		return row(<SettingsListField {...props} value={value} />, "wide");
	const validString = typeof value === "string" || value === null && schema.nullable;
	if (schema.type !== "string" || !validString)
		throw new Error(`设置字段缺少有效的展示值: ${field.path}`);

	if (field.type === "model") return row(<ModelSelect {...props} emptyLabel="使用当前模型" models={models} value={value} />, "fluid");
	if (field.type === "profile") {
		const profiles = valueAt("profiles");
		if (!isRecord(profiles)) throw new Error("Discord 配置缺少 profiles");
		return row(<SettingsSelect {...props} options={Object.keys(profiles)} value={value} />);
	}
	const options = schema.choices;
	if (!options) return row(<Input aria-label={label} value={value ?? ""} disabled={disabled}
		onChange={event => change(event.target.value || (schema.nullable ? null : ""))} />, "fluid");
	if (field.type !== "thinking" && !schema.nullable && value !== null)
		return row(<SettingsChoice {...props} value={value} options={options} />, "choice");
	const select = { ...props, options, value, emptyLabel: schema.nullable ? "使用当前思考等级" : undefined };
	if (field.type !== "thinking") return row(<SettingsSelect {...select} />);
	const key = valueAt(field.path.replace(/[^.]+$/, "model"));
	const model = key === null ? currentModel : models.find(model => modelKey(model) === key);
	const levels = options.filter(option => model?.thinking.levels.some(level => level === option.value));
	const effective = value && model?.thinking.resolved[value];
	const display = effective && effective !== value ? `${value}（当前按 ${effective} 执行）` : undefined;
	return row(<SettingsSelect {...select} options={levels} disabled={disabled || !levels.length} display={display} />);
}
