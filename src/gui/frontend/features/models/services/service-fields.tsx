import { useId } from "react";
import { MODEL_INPUT_MODALITIES, type ModelInputModality } from "@earendil-works/pi-ai/providers/model-schema";
import { equalConfigValues } from "../../../../../harness/config/values.ts";
import { Input } from "@/ui/controls/input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/controls/select.tsx";
import { Switch } from "@/ui/controls/switch.tsx";
import { ToggleGroup, ToggleGroupItem } from "@/ui/controls/toggle-group.tsx";
import { SettingsChoice, SettingsFieldError, SettingsRow } from "@/forms/settings-controls.tsx";
import type { ChangeConfig } from "./service-draft.ts";

export const textValue = (value: unknown): string => typeof value === "string" || typeof value === "number" ? String(value) : "";
const unset = "@unset";

export function serviceFields<T extends object>(values: T, defaults: Partial<T>, disabled: boolean, change: ChangeConfig, ...path: string[]) {
	return <K extends keyof T & string>(key: K) => ({
		value: values[key], defaultValue: defaults[key], disabled,
		change: (value: T[K] | undefined) => change([...path, key], value),
	});
}

type FieldProps<T, Value = T> = {
	label: string;
	value: Value | undefined;
	defaultValue: Value | undefined;
	change: (value: T | undefined) => void;
	disabled: boolean;
};

type FieldOptions = { placeholder?: string | undefined; required?: boolean; error?: string | undefined };

// 自定义采样参数允许任意 JSON 值，输入框只展示文本和数字。
export function ServiceText({ label, value, change, disabled, placeholder, defaultValue, inputMode, required, error }: FieldProps<string, unknown> & FieldOptions & { inputMode?: "decimal" }) {
	const id = useId();
	return <SettingsRow label={label} htmlFor={id} layout="fluid" disabled={disabled}
		labelStatus={<SettingsFieldError message={error} id={`${id}-error`} />}
		{...(!required && { reset: { value: value ?? defaultValue, defaultValue, apply: () => change(undefined) } })}>
		<Input id={id} aria-label={label} required={required} disabled={disabled} value={textValue(value)}
			aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined}
			type="text" autoComplete="off" spellCheck={false} inputMode={inputMode} placeholder={placeholder}
			onChange={(event) => change(event.target.value || undefined)} />
	</SettingsRow>;
}

export function ServiceNumber({ change, ...props }: FieldProps<string | number, unknown> & FieldOptions) {
	return <ServiceText {...props} inputMode="decimal" change={(text) => {
		const numeric = text !== undefined && /^-?\d+(?:\.\d+)?$/.test(text) && Number.isFinite(Number(text));
		change(numeric ? Number(text) : text);
	}} />;
}

export function ServiceChoice<T extends string>({ label, value, change, disabled, options, optionAvailable, radio = false, required = false, defaultValue, unsetLabel, placeholder, unavailable, hint, error }: FieldProps<T> & FieldOptions & {
	unavailable?: string | undefined;
	hint?: string | undefined;
	options: readonly T[];
	optionAvailable?: (option: T) => boolean;
	radio?: boolean;
	unsetLabel?: string;
}) {
	const id = useId();
	const description = unavailable ?? hint;
	const blocked = disabled || Boolean(unavailable);
	const effective = value ?? defaultValue;
	const current = effective ?? (unsetLabel ? unset : "");
	const select = (next: string) => change(next === unset || next === defaultValue ? undefined : options.find(option => option === next));
	return <SettingsRow label={label} layout={radio ? "choice" : "fluid"} disabled={disabled}
		labelStatus={<SettingsFieldError message={error} id={`${id}-error`} />}
		description={description && <span id={id}>{description}</span>}
		{...(!required && { reset: { value: effective, defaultValue, apply: () => change(undefined) } })}>
		{radio ? <SettingsChoice label={label} value={current} options={options} disabled={blocked} change={select} />
			: <Select value={current} disabled={blocked} onValueChange={select}>
				<SelectTrigger aria-label={label} aria-invalid={!!error} aria-describedby={error ? `${id}-error` : description ? id : undefined}>
					<SelectValue placeholder={placeholder}>{current === unset ? unsetLabel : current || undefined}</SelectValue>
				</SelectTrigger>
				<SelectContent>
					{unsetLabel && defaultValue === undefined && <SelectItem value={unset}>{unsetLabel}</SelectItem>}
					{options.map((option) => <SelectItem key={option} value={option} disabled={optionAvailable?.(option) === false}>{option}</SelectItem>)}
				</SelectContent>
			</Select>}
	</SettingsRow>;
}

const inputModalities = (value: string[] = []) => MODEL_INPUT_MODALITIES.filter((modality) => value.includes(modality));

export function ServiceInput({ label, value, defaultValue, disabled, change }: FieldProps<ModelInputModality[]>) {
	const selected = inputModalities(value ?? defaultValue);
	const defaults = inputModalities(defaultValue);
	return <SettingsRow label={label} layout="fluid" disabled={disabled}
		reset={{ value: selected, defaultValue: defaults, apply: () => change(undefined) }}>
		<ToggleGroup type="multiple" variant="outline" className="gap-[var(--space-2)]" aria-label={label}
			value={selected} disabled={disabled} onValueChange={(value) => {
				const next = inputModalities(value);
				change(equalConfigValues(next, defaults) ? undefined : next);
			}}>
			{MODEL_INPUT_MODALITIES.map((modality) => <ToggleGroupItem key={modality} value={modality}
				className="min-w-0 flex-1 font-normal" aria-label={modality}>
				{modality}
			</ToggleGroupItem>)}
		</ToggleGroup>
	</SettingsRow>;
}

export function ServiceOutput({ value, defaultValue, change, disabled }: Omit<FieldProps<("text" | "image")[]>, "label">) {
	const mode = (output: typeof value) => output && (output.includes("text") ? "image + text" : "image");
	return <ServiceChoice radio label="输出类型" value={mode(value)} defaultValue={mode(defaultValue)} disabled={disabled}
		options={["image", "image + text"]} change={next => change(next ? ["image", "text"] : undefined)} />;
}

export function ServiceBoolean({ label, value, defaultValue, placeholder, disabled, change, unavailable }: FieldProps<boolean> & {
	unavailable?: string | undefined; placeholder?: string;
}) {
	const id = useId();
	const effective = value ?? defaultValue;
	const description = unavailable ?? (effective === undefined ? placeholder : undefined);
	return <SettingsRow label={label} htmlFor={id} disabled={disabled}
		description={description && <span id={`${id}-hint`}>{description}</span>}
		reset={{ value: effective, defaultValue, apply: () => change(undefined) }}>
		<Switch id={id} aria-label={label} aria-describedby={description ? `${id}-hint` : undefined}
			checked={effective === true} disabled={disabled || Boolean(unavailable)} onCheckedChange={(next) => change(next === defaultValue ? undefined : next)} />
	</SettingsRow>;
}
