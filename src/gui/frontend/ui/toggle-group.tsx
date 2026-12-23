import { createContext, useContext, useId, type ComponentProps } from "react";
import { ToggleGroup as Primitive } from "radix-ui";
import { cn } from "./class-names.ts";
import { controlSize } from "./control-size.ts";
import { AnimatedBackground } from "./motion/animated-background.tsx";

const Group = createContext<{ style: string; highlight?: { id: string; value: string } }>({ style: "" });

type Selection = { type: "single"; value: string } | { type: "multiple"; value: string[] };

export function ToggleGroup({ className, variant, size = "default", animated, children, ...props }: ComponentProps<typeof Primitive.Root> & Selection & {
	defaultValue?: never;
	variant?: "outline"; size?: keyof typeof controlSize; animated?: boolean;
}) {
	const id = useId();
	const style = cn(controlSize[size], variant === "outline" ? "border-input bg-(--surface)" : "bg-transparent");
	const group = animated && props.type === "single" ? { style, highlight: { id, value: props.value } } : { style };
	return <Primitive.Root className={cn("flex items-center justify-center gap-1", className)} {...props}>
		<Group value={group}>{children}</Group>
	</Primitive.Root>;
}

export function ToggleGroupItem({ className, children, ...props }: ComponentProps<typeof Primitive.Item>) {
	const { style, highlight } = useContext(Group);
	return <Primitive.Item data-slot="toggle-group-item" className={cn(
		"inline-flex items-center justify-center gap-[0.5em] rounded-md border border-transparent text-sm leading-normal font-medium transition-[background-color,color,border-color,box-shadow] hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-45 data-[state=on]:border-primary/40 data-[state=on]:bg-(--selected) data-[state=on]:text-(--selected-foreground) [&_svg]:pointer-events-none [&_svg]:size-[1.15em] [&_svg]:shrink-0",
		style, highlight && "animated-background-target", className,
	)} {...props}>
		{highlight && <AnimatedBackground active={highlight.value === props.value} layoutId={highlight.id} />}
		{children}
	</Primitive.Item>;
}
