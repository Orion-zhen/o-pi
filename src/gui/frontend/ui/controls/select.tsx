import type { ComponentProps } from "react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { Select as Primitive, Toolbar } from "radix-ui";
import { cn } from "../class-names.ts";
import { fieldSize, type FieldDensity } from "./control-size.ts";
import "../floating/dropdown.css";

export const Select = Primitive.Root;
export const SelectValue = Primitive.Value;
export const SelectSeparator = Primitive.Separator;

type TriggerProps = ComponentProps<typeof Primitive.Trigger>;
export function SelectTrigger({ className, children, density = "default", ...props }: TriggerProps & { density?: FieldDensity }) {
	return <Primitive.Trigger data-slot="select-trigger" className={cn(
		"inline-flex w-fit min-w-0 items-center justify-between gap-[0.5em] rounded-md border border-input bg-(--surface) text-sm leading-normal transition-[background-color,color,border-color,box-shadow] hover:bg-accent disabled:pointer-events-none disabled:opacity-45 aria-invalid:border-destructive data-[state=open]:bg-accent [&>span:first-child]:min-w-0 [&>span:first-child]:truncate",
		fieldSize[density], className,
	)} {...props}>
		{children}
		<Primitive.Icon asChild><ChevronDownIcon data-slot="select-icon" className="size-(--icon-small) shrink-0 text-muted-foreground" /></Primitive.Icon>
	</Primitive.Trigger>;
}

export function ToolbarSelectTrigger({ disabled, ...props }: TriggerProps) {
	return <Toolbar.Button asChild disabled={disabled}><SelectTrigger density="compact" {...props} /></Toolbar.Button>;
}

export function SelectContent({ children, ...props }: ComponentProps<typeof Primitive.Content>) {
	return <Primitive.Portal>
		<Primitive.Content data-slot="select-content" position="popper" align="end" sideOffset={6} collisionPadding={8}
			className="floating-surface z-50 min-w-[min(var(--radix-select-trigger-width),var(--radix-select-content-available-width))] max-w-(--radix-select-content-available-width) overflow-hidden rounded-lg border text-sm leading-normal text-popover-foreground outline-none" {...props}>
			<Primitive.Viewport data-slot="select-viewport">{children}</Primitive.Viewport>
		</Primitive.Content>
	</Primitive.Portal>;
}

export function SelectItem({ children, ...props }: ComponentProps<typeof Primitive.Item>) {
	return <Primitive.Item data-slot="select-item" className="grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-[1em] wrap-anywhere rounded-sm px-2 py-(--menu-item-inset) outline-none select-none data-[highlighted]:bg-accent data-[disabled]:pointer-events-none data-[disabled]:opacity-45" {...props}>
		<Primitive.ItemText>{children}</Primitive.ItemText>
		<span className="flex size-(--icon-medium) items-center justify-center text-(--ring)">
			<Primitive.ItemIndicator><CheckIcon className="size-(--icon-small)" /></Primitive.ItemIndicator>
		</span>
	</Primitive.Item>;
}
