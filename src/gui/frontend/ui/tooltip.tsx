import { useEffect, useState, type ComponentProps, type ReactElement } from "react";
import { Tooltip } from "radix-ui";

export function TooltipProvider(props: ComponentProps<typeof Tooltip.Provider>) {
	return <Tooltip.Provider delayDuration={350} disableHoverableContent {...props} />;
}

export function Hint({ content, children, side = "top", disabled = false, followPointer }: {
	content: string | undefined; children: ReactElement; side?: ComponentProps<typeof Tooltip.Content>["side"];
	disabled?: boolean; followPointer?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [offset, setOffset] = useState<number | null>(null);
	useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
	if (!content) return children;
	return <Tooltip.Root open={open && !disabled} onOpenChange={setOpen}>
		<Tooltip.Trigger asChild
			onPointerMove={followPointer ? (event) => {
				if (event.pointerType === "touch") return;
				const bounds = event.currentTarget.getBoundingClientRect();
				setOffset(side === "top" || side === "bottom" ? event.clientX - bounds.left : event.clientY - bounds.top);
			} : undefined}
			onFocus={(event) => { event.preventDefault(); if (followPointer) setOffset(null); }}
		>{children}</Tooltip.Trigger>
		<Tooltip.Portal>
			<Tooltip.Content data-slot="tooltip-content" side={side} sideOffset={6} align={offset === null ? "center" : "start"} alignOffset={offset ?? 0}
				className="pointer-events-none z-50 w-fit max-w-[min(24rem,calc(100vw-1rem))] origin-(--radix-tooltip-content-transform-origin) rounded-md bg-foreground px-3 py-1.5 text-[length:var(--text-caption)] text-left whitespace-pre-line [overflow-wrap:anywhere] text-background">
				{content}
				<Tooltip.Arrow className="z-50 size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground" />
			</Tooltip.Content>
		</Tooltip.Portal>
	</Tooltip.Root>;
}
