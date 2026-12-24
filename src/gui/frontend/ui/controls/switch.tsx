import type * as React from "react";
import { Switch as SwitchPrimitive } from "radix-ui";
import { cn } from "../class-names.ts";

export function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
	return <SwitchPrimitive.Root data-slot="switch" className={cn(
		"group/switch inline-grid w-fit shrink-0 place-items-center rounded-full disabled:cursor-not-allowed disabled:opacity-45",
		className,
	)} {...props}>
		<span className="pointer-events-none flex w-[2.75em] rounded-full bg-foreground/20 p-[0.125em] transition-colors group-data-[state=checked]/switch:bg-primary">
			<SwitchPrimitive.Thumb data-slot="switch-thumb" className="size-[1.25em] rounded-full bg-(--control-thumb) shadow-sm transition-transform data-[state=checked]:translate-x-full" />
		</span>
	</SwitchPrimitive.Root>;
}
