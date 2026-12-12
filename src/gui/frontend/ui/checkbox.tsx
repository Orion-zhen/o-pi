import type { ComponentProps } from "react";
import { Check, Minus } from "lucide";
import { MorphIcon } from "morphicons/react";
import { Checkbox as Primitive } from "radix-ui";

export function Checkbox({ checked, ...props }: Omit<ComponentProps<typeof Primitive.Root>, "defaultChecked"> & { checked: boolean | "indeterminate" }) {
	return <Primitive.Root data-slot="checkbox" checked={checked}
		className="peer size-[1.25em] shrink-0 rounded-[0.35em] border border-input bg-(--surface) transition-[border-color,box-shadow,background-color] disabled:cursor-not-allowed disabled:opacity-45 aria-invalid:border-destructive aria-invalid:ring-destructive/20 [&:not([data-state=unchecked])]:border-primary [&:not([data-state=unchecked])]:bg-primary [&:not([data-state=unchecked])]:text-primary-foreground"
		{...props}>
		<Primitive.Indicator className="grid place-content-center text-current transition-none">
			<MorphIcon icon={checked === "indeterminate" ? Minus : Check} spring="smooth" size="1em" />
		</Primitive.Indicator>
	</Primitive.Root>;
}
