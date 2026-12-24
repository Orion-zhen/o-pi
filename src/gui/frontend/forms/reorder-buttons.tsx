import { moveItem } from "../../../client/reorder.ts";
import { ArrowDown, ArrowUp } from "lucide-react";
import { IconButton } from "@/ui/controls/icon-button.tsx";

export function ReorderButtons<T>({ label, kind = "", items, index, disabled, change }: {
	label: string; kind?: string; items: readonly T[]; index: number; disabled: boolean; change: (next: T[]) => void;
}) {
	function move(target: number) {
		change(moveItem(items, index, target));
	}
	return <>
		<IconButton label={`上移${kind} ${label}`} tooltip={`上移${kind}`} size="icon-sm"
			disabled={disabled || index === 0} onClick={() => move(index - 1)}><ArrowUp /></IconButton>
		<IconButton label={`下移${kind} ${label}`} tooltip={`下移${kind}`} size="icon-sm"
			disabled={disabled || index === items.length - 1} onClick={() => move(index + 1)}><ArrowDown /></IconButton>
	</>;
}
