import type { ComponentProps } from "react";
import { cn } from "../class-names.ts";
import { controlSize, fieldSize, type FieldDensity } from "./control-size.ts";

const fieldStyle = "w-full rounded-md border border-input bg-(--surface) text-sm transition-[border-color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45 aria-invalid:border-destructive aria-invalid:ring-destructive/20";

export function Input({ className, density = "default", ...props }: ComponentProps<"input"> & { density?: FieldDensity }) {
	return <input data-slot="input" className={cn(
		fieldStyle, "min-w-0 leading-normal file:inline-flex file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground",
		fieldSize[density], className,
	)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
	return <textarea data-slot="textarea" className={cn(fieldStyle, "flex field-sizing-content leading-relaxed", controlSize.default, className)} {...props} />;
}
