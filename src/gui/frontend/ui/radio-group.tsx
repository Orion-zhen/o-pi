import { CircleIcon } from "lucide-react";
import { Label, RadioGroup } from "radix-ui";
import type { ReactNode } from "react";

export function RadioOptions<T extends string>({ label, value, options, change, disabled, className, optionClassName }: {
	label: string; value: string; options: readonly (T | { value: T; label: ReactNode })[];
	change: (value: T) => void; disabled: boolean; className?: string; optionClassName?: string;
}) {
	return <RadioGroup.Root className={className} orientation="horizontal" aria-label={label} value={value}
		onValueChange={(next) => change(next as T)} disabled={disabled}>
		{options.map((option) => {
			const { value, label } = typeof option === "string" ? { value: option, label: option } : option;
			return <Label.Root key={value} className={`flex cursor-pointer items-center gap-2 text-sm leading-none font-normal select-none ${optionClassName ?? ""}`}>
				<RadioGroup.Item value={value} className="aspect-square size-4 shrink-0 rounded-full border border-input text-primary shadow-xs transition-[color,box-shadow] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30">
					<RadioGroup.Indicator className="relative flex items-center justify-center">
						<CircleIcon className="absolute size-2 fill-primary" />
					</RadioGroup.Indicator>
				</RadioGroup.Item>
				{label}
			</Label.Root>;
		})}
	</RadioGroup.Root>;
}
