import { createContext, useContext, useRef, type ComponentProps } from "react";
import { AnimatePresence, motion, usePresence } from "motion/react";
import { cn } from "../class-names.ts";
import { Dialog as SheetPrimitive } from "radix-ui";
import { useSlide, type SlideDrag } from "../motion/use-slide.ts";

type SheetState = { open: boolean; drag?: SlideDrag | undefined };
const SheetContext = createContext<SheetState>({ open: false });

export function Sheet({ open, drag, ...props }: Omit<ComponentProps<typeof SheetPrimitive.Root>, "defaultOpen"> & SheetState) {
	const expanded = open || !!drag;
	return <SheetContext value={{ open: expanded, drag }}><SheetPrimitive.Root open={expanded} {...props} /></SheetContext>;
}
export const SheetTrigger = SheetPrimitive.Trigger;
export const SheetClose = SheetPrimitive.Close;

export function SheetContent(props: ComponentProps<typeof SheetPrimitive.Content>) {
	const { open } = useContext(SheetContext);
	return <AnimatePresence>{open && <Drawer {...props} />}</AnimatePresence>;
}

function Drawer({ className, children, ...props }: ComponentProps<typeof SheetPrimitive.Content>) {
	const { drag } = useContext(SheetContext);
	const [present, remove] = usePresence();
	const panel = useRef<HTMLDivElement>(null);
	const { x, progress } = useSlide(panel, "left", present, drag, remove);
	return <SheetPrimitive.Portal forceMount container={document.getElementById("root")}>
		<SheetPrimitive.Overlay asChild>
			<motion.div style={{ opacity: progress }} data-slot="sheet-overlay" className="modal-layer sheet-layer" inert={!present}>
				<SheetPrimitive.Content asChild {...props}>
					<motion.div ref={panel} data-slot="sheet-content" style={{ x }}
						className={cn("floating-surface flex min-h-0 min-w-0 basis-3/4 flex-col gap-4 border-r outline-none", className)}>{children}</motion.div>
				</SheetPrimitive.Content>
			</motion.div>
		</SheetPrimitive.Overlay>
	</SheetPrimitive.Portal>;
}

export function SheetTitle({ className, ...props }: ComponentProps<typeof SheetPrimitive.Title>) {
	return <SheetPrimitive.Title data-slot="sheet-title" className={cn("font-semibold text-foreground", className)} {...props} />;
}
