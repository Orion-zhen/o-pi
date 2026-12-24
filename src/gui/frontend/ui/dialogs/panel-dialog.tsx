import { useRef, type ReactNode, type Ref } from "react";
import { ChevronLeft, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Fade } from "../motion/animated.tsx";
import { settle } from "../motion/transitions.ts";
import { IconButton } from "../controls/icon-button.tsx";
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle } from "./dialog.tsx";

export function PanelDialog({ title, ref, children, back, close, restoreFocus }: {
	title: string;
	back?: { label: string; onClick: () => void } | undefined;
	ref?: Ref<HTMLDivElement>;
	children: ReactNode;
	close: () => void;
	restoreFocus: () => void;
}) {
	const trigger = useRef<HTMLElement | null>(null);
	return <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
		<DialogContent
			ref={ref}
			className="panel"
			aria-describedby={undefined}
			onEscapeKeyDown={(event) => {
				if (!back || event.defaultPrevented) return;
				event.preventDefault();
				back.onClick();
			}}
			onOpenAutoFocus={(event) => {
				event.preventDefault();
				const active = document.activeElement;
				if (active instanceof HTMLElement && active.matches(":focus-visible")) trigger.current = active;
				if (event.target instanceof HTMLElement) event.target.focus();
			}}
			onCloseAutoFocus={(event) => {
				event.preventDefault();
				trigger.current?.focus();
				if (document.activeElement !== trigger.current) restoreFocus();
			}}
		>
			<DialogHeader className="panel-header">
				<AnimatePresence initial={false} mode="popLayout">
					{back && <Fade><IconButton {...back}><ChevronLeft /></IconButton></Fade>}
				</AnimatePresence>
				<DialogTitle asChild><motion.h2 layout="position" transition={settle}>{title}</motion.h2></DialogTitle>
				<DialogClose asChild>
					<IconButton label="关闭面板"><X /></IconButton>
				</DialogClose>
			</DialogHeader>
			<div className="panel-body">{children}</div>
		</DialogContent>
	</Dialog>;
}
