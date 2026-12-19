import { createContext, useContext, useState, type ComponentProps } from "react";
import { Collapsible as Primitive } from "radix-ui";

const Expanded = createContext(false);
export const ContentVisible = createContext(true);

function Collapsible({ open, defaultOpen = false, onOpenChange, ...props }: ComponentProps<typeof Primitive.Root>) {
	const [expanded, setExpanded] = useState(defaultOpen);
	const value = open ?? expanded;
	return <Expanded value={value}><Primitive.Root data-slot="collapsible" open={value} onOpenChange={(next) => {
		setExpanded(next);
		onOpenChange?.(next);
	}} {...props} /></Expanded>;
}

function CollapsibleTrigger(props: ComponentProps<typeof Primitive.Trigger>) {
	return <Primitive.Trigger data-slot="collapsible-trigger" {...props} />;
}

export function CollapseBody({ open, children, className = "", ...props }: ComponentProps<"div"> & { open: boolean }) {
	const visible = useContext(ContentVisible) && open;
	return <div {...props} className={`collapse-content ${className}`} data-state={open ? "open" : "closed"} inert={!open} aria-hidden={!open}>
		<ContentVisible value={visible}><div className="collapse-inner">{children}</div></ContentVisible>
	</div>;
}

function CollapsibleContent({ children, lazy, ...props }: Omit<ComponentProps<typeof Primitive.Content>, "forceMount"> & { lazy?: boolean | undefined }) {
	const open = useContext(Expanded);
	const [mounted, setMounted] = useState(!lazy || open);
	if (open && !mounted) setMounted(true);
	return <Primitive.Content {...props} forceMount data-slot="collapsible-content">
		{/* Radix 测量外层时会暂停过渡，动画放在内层以保留连续反向切换。 */}
		<CollapseBody open={open}>{mounted && children}</CollapseBody>
	</Primitive.Content>;
}

export { Collapsible, CollapsibleTrigger, CollapsibleContent };
