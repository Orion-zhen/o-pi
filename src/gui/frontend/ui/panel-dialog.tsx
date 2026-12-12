import { useRef, type ReactNode, type Ref } from "react";
import { X } from "lucide-react";
import { IconButton } from "./icon-button.tsx";
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle } from "./dialog.tsx";

export function PanelDialog({ title, ref, children, close, restoreFocus }: {
	title: string;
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
				<DialogTitle>{title}</DialogTitle>
				<DialogClose asChild>
					<IconButton label="关闭面板"><X /></IconButton>
				</DialogClose>
			</DialogHeader>
			<div className="panel-body">{children}</div>
		</DialogContent>
	</Dialog>;
}
