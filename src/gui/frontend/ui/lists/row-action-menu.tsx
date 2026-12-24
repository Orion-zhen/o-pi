import { useRef, useState, type KeyboardEvent } from "react";
import { Ellipsis } from "lucide-react";
import { Button } from "../controls/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../floating/dropdown-menu.tsx";
import { Crossfade } from "../motion/animated.tsx";

type Action = { label: string; run: () => void; confirm?: string };

export function useRowActionMenu(enabled: boolean) {
	const [origin, setOrigin] = useState<HTMLButtonElement | null>(null);
	if (!enabled && origin) setOrigin(null);
	return {
		trigger: enabled ? {
			"aria-keyshortcuts": "Shift+F10",
			onKeyDownCapture(event: KeyboardEvent<HTMLButtonElement>) {
				if (event.altKey || event.ctrlKey || event.metaKey) return;
				if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
				event.preventDefault();
				setOrigin(event.currentTarget);
			},
		} : {},
		render: (label: string, actions: Action[]) => <>
			<Button type="button" size="icon-sm" variant="ghost" className="row-menu-trigger" tabIndex={-1} disabled={!enabled}
				aria-label={label} aria-haspopup="menu" aria-expanded={!!origin}
				onClick={event => setOrigin(origin ? null : event.currentTarget)}><Ellipsis /></Button>
			{origin && <RowActionMenu origin={origin} close={() => setOrigin(null)} actions={actions} />}
		</>,
	};
}

function RowActionMenu({ origin, close, actions }: { origin: HTMLButtonElement; close: () => void; actions: Action[] }) {
	const [confirming, setConfirming] = useState<string>();
	const first = useRef<HTMLDivElement>(null);
	const selected = useRef<Action>(undefined);
	const outside = useRef(false);
	return <DropdownMenu defaultOpen modal={false} onOpenChange={open => { if (!open) close(); }}>
		<DropdownMenuTrigger asChild><span className="self-stretch" aria-hidden="true" /></DropdownMenuTrigger>
		<DropdownMenuContent aria-label="行操作" align="end" onFocus={event => { if (event.target === event.currentTarget) first.current?.focus(); }}
			onInteractOutside={event => {
				if (event.target instanceof Element && event.target.closest(".row-menu-trigger") === origin) event.preventDefault();
				else outside.current = true;
			}} onCloseAutoFocus={event => {
				event.preventDefault();
				if (!outside.current) origin.focus();
				selected.current?.run();
			}}>
			{actions.map((action, index) => <DropdownMenuItem key={action.label} ref={index === 0 ? first : undefined}
				onBlur={() => setConfirming(undefined)} onSelect={event => {
					if (action.confirm && confirming !== action.label) { event.preventDefault(); setConfirming(action.label); }
					else selected.current = action;
				}}>{action.confirm ? <Crossfade value={confirming === action.label ? action.confirm : action.label} /> : action.label}</DropdownMenuItem>)}
		</DropdownMenuContent>
	</DropdownMenu>;
}
