import type { ComponentProps } from "react";
import { Slot } from "radix-ui";
import { cn } from "./class-names.ts";
import { controlSize } from "./control-size.ts";

const variants = {
	default: "bg-primary text-primary-foreground hover:bg-primary-hover active:bg-primary-active",
	destructive: "bg-destructive text-destructive-foreground hover:bg-destructive-hover active:bg-destructive-active",
	outline: "border-input bg-background hover:bg-accent active:bg-secondary-active hover:text-accent-foreground",
	secondary: "bg-secondary text-secondary-foreground hover:bg-accent active:bg-secondary-active",
	ghost: "hover:bg-accent active:bg-secondary-active hover:text-accent-foreground",
	link: "text-(--link) underline-offset-4 hover:underline",
};
const sizes = {
	...controlSize,
	xs: "gap-[0.375em] px-[0.6em] py-[0.35em] text-xs",
	icon: "p-[0.75em]",
	"icon-xs": "p-[0.4em] text-xs",
	"icon-sm": "p-[0.55em]",
};

export function Button({ className, variant = "default", size = "default", asChild, ...props }: ComponentProps<"button"> & {
	variant?: keyof typeof variants; size?: keyof typeof sizes; asChild?: boolean;
}) {
	const Comp = asChild ? Slot.Root : "button";
	return <Comp data-slot="button" className={cn(
		"inline-flex shrink-0 items-center justify-center gap-[0.5em] rounded-md border border-transparent text-sm leading-normal font-medium whitespace-nowrap transition-[background-color,color,border-color,box-shadow] disabled:pointer-events-none disabled:opacity-45 aria-invalid:border-destructive aria-invalid:ring-destructive/20 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[1.15em]",
		variants[variant], sizes[size], className,
	)} {...props} />;
}
