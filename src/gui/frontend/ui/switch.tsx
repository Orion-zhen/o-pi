import type * as React from "react";
import { Switch as SwitchPrimitive } from "radix-ui";
import { cn } from "./class-names.ts";

export function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
	return <SwitchPrimitive.Root data-slot="switch" className={cn(
		"inline-flex h-[1.5em] w-[2.75em] shrink-0 items-center rounded-full bg-foreground/20 p-[0.125em] control-focus focus-visible:outline-offset-2 transition-[background-color,box-shadow] disabled:cursor-not-allowed disabled:opacity-45 data-[state=checked]:bg-primary",
		className,
	)} {...props}>
		<SwitchPrimitive.Thumb data-slot="switch-thumb" className="pointer-events-none block size-[1.25em] rounded-full bg-(--control-thumb) shadow-sm transition-transform data-[state=checked]:translate-x-[1.25em] data-[state=unchecked]:translate-x-0" />
	</SwitchPrimitive.Root>;
}
