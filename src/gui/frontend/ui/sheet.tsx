import { createContext, useContext, type ComponentProps } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { cn } from "./class-names.ts";
import { Dialog as SheetPrimitive } from "radix-ui";
import { fade, settle } from "./motion/transitions.ts";

const Expanded = createContext(false);

export function Sheet({ open, ...props }: Omit<ComponentProps<typeof SheetPrimitive.Root>, "defaultOpen"> & { open: boolean }) {
	return <Expanded value={open}><SheetPrimitive.Root open={open} {...props} /></Expanded>;
}
export const SheetTrigger = SheetPrimitive.Trigger;
export const SheetClose = SheetPrimitive.Close;

export function SheetContent(props: ComponentProps<typeof SheetPrimitive.Content>) {
	const open = useContext(Expanded);
	return <AnimatePresence>{open && <Drawer {...props} />}</AnimatePresence>;
}

function Drawer({ className, children, ...props }: ComponentProps<typeof SheetPrimitive.Content>) {
	const present = useIsPresent();
	return <SheetPrimitive.Portal forceMount container={document.getElementById("root")}>
		<SheetPrimitive.Overlay asChild>
			<motion.div {...fade} data-slot="sheet-overlay" className="modal-layer sheet-layer" inert={!present}>
				<SheetPrimitive.Content asChild {...props}>
					<motion.div data-slot="sheet-content" initial={{ x: "-100%" }} animate={{ x: "0%" }} exit={{ x: "-100%" }} transition={settle}
						className={cn("floating-surface flex min-h-0 min-w-0 basis-3/4 flex-col gap-4 border-r outline-none", className)}>{children}</motion.div>
				</SheetPrimitive.Content>
			</motion.div>
		</SheetPrimitive.Overlay>
	</SheetPrimitive.Portal>;
}

export function SheetTitle({ className, ...props }: ComponentProps<typeof SheetPrimitive.Title>) {
	return <SheetPrimitive.Title data-slot="sheet-title" className={cn("font-semibold text-foreground", className)} {...props} />;
}
