import type * as React from "react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { Select as SelectPrimitive, Toolbar } from "radix-ui";
import { cn } from "./class-names.ts";
import { fieldSize, type FieldDensity } from "./control-size.ts";
import "./dropdown.css";

export const Select = SelectPrimitive.Root;
export const SelectValue = SelectPrimitive.Value;
export const SelectSeparator = SelectPrimitive.Separator;

export function SelectTrigger({ className, children, density = "default", ...props }: React.ComponentProps<typeof SelectPrimitive.Trigger> & { density?: FieldDensity }) {
	return (
		<SelectPrimitive.Trigger
			data-slot="select-trigger"
			className={cn(
				"inline-flex w-fit min-w-0 items-center justify-between gap-[0.5em] rounded-md border border-input bg-(--surface) text-sm leading-normal transition-[background-color,color,border-color,box-shadow] hover:bg-accent disabled:pointer-events-none disabled:opacity-45 data-[state=open]:bg-accent [&>span:first-child]:min-w-0 [&>span:first-child]:truncate",
				fieldSize[density],
				className,
			)}
			{...props}
		>
			{children}
			<SelectPrimitive.Icon asChild>
				<ChevronDownIcon data-slot="select-icon" className="size-[1em] shrink-0 text-muted-foreground" />
			</SelectPrimitive.Icon>
		</SelectPrimitive.Trigger>
	);
}

export function ToolbarSelectTrigger({ disabled, ...props }: React.ComponentProps<typeof SelectPrimitive.Trigger>) {
	return <Toolbar.Button asChild disabled={disabled}><SelectTrigger density="compact" {...props} /></Toolbar.Button>;
}

export function SelectContent({ className, children, align = "end", sideOffset = 6, ...props }: React.ComponentProps<typeof SelectPrimitive.Content>) {
	return (
		<SelectPrimitive.Portal>
			<SelectPrimitive.Content
				data-slot="select-content"
				position="popper"
				align={align}
				sideOffset={sideOffset}
				collisionPadding={8}
				className={cn(
					"floating-surface z-50 min-w-[min(var(--radix-select-trigger-width),var(--radix-select-content-available-width))] max-w-(--radix-select-content-available-width) overflow-hidden rounded-lg border text-sm leading-normal text-popover-foreground outline-none",
					className,
				)}
				{...props}
			>
				<SelectPrimitive.Viewport data-slot="select-viewport">{children}</SelectPrimitive.Viewport>
			</SelectPrimitive.Content>
		</SelectPrimitive.Portal>
	);
}

export function SelectItem({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Item>) {
	return (
		<SelectPrimitive.Item
			data-slot="select-item"
			className={cn(
				"grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-[1em] rounded-sm px-2 py-(--menu-item-inset) outline-none select-none data-[highlighted]:bg-accent data-[disabled]:pointer-events-none data-[disabled]:opacity-45",
				className,
			)}
			{...props}
		>
			<SelectPrimitive.ItemText className="min-w-0 wrap-anywhere">{children}</SelectPrimitive.ItemText>
			<span className="flex size-[1.15em] items-center justify-center text-(--ring)">
				<SelectPrimitive.ItemIndicator><CheckIcon className="size-[1em]" /></SelectPrimitive.ItemIndicator>
			</span>
		</SelectPrimitive.Item>
	);
}
