import { useEffect, useState } from "react";
import { Input } from "@/ui/input.tsx";

export function SettingsNumber({ label, value, disabled, change, limits, step = "any", unit, sliderStep }: {
	label: string; value: number | undefined; disabled: boolean; change: (value: number) => void;
	limits: { minimum?: number; maximum?: number }; step?: number | "any"; unit?: string | undefined; sliderStep?: number;
}) {
	const { minimum: min, maximum: max } = limits;
	const saved = value?.toString() ?? "";
	const [text, setText] = useState(saved);
	useEffect(() => setText(saved), [saved]);
	return <div className="settings-number-control">
		{sliderStep !== undefined && <input type="range" aria-label={`${label}滑块`} min={min} max={max} step={sliderStep}
			value={value} disabled={disabled} onChange={(event) => change(event.target.valueAsNumber)} />}
		<Input className="settings-number" aria-label={label} aria-description={unit} type="number" min={min} max={max}
			step={step} value={text} disabled={disabled} required={sliderStep !== undefined}
			onChange={(event) => {
				setText(event.target.value);
				if (event.target.value && event.target.validity.valid) change(event.target.valueAsNumber);
			}} onBlur={() => setText(saved)} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
		{unit && <span>{unit}</span>}
	</div>;
}
